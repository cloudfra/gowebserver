// Copyright 2022 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package gowebserver

// https://astaxie.gitbooks.io/build-web-application-with-golang/content/en/04.5.html
// http://sanatgersappa.blogspot.com/2013/03/handling-multiple-file-uploads-in-go.html
import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/cloudfra/gowebserver/internal"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
)

var uploadHTML = mustLoadTemplate("upload")

const (
	uploadFileFormName = "gowebserveruploadfile[]"
)

type uploadHTTPHandler struct {
	tp                 trace.TracerProvider
	uploadHTTPPath     string
	uploadDirectory    string
	uploadedBytesTotal metric.Int64Counter
	uploadedFilesTotal metric.Int64Counter
	// How long an upload request took, by result.
	requestDuration metric.Float64Histogram
	tmpl            *template.Template
}

type uploadResponse struct {
	Success bool  `json:"success"`
	Error   error `json:"error,omitempty"`
}

const (
	uploadTraceName = "uploadHTTPHandler"
)

// What an upload came to, the "result" of upload_request_duration_seconds.
const (
	uploadOK       = "ok"
	uploadRejected = "rejected" // the request's fault: another origin, or not a form
	uploadFailed   = "failed"   // the server couldn't store a file
)

// uploadSeconds are the histogram buckets for how long uploads take,
// which is mostly how long the client takes to send the files.
var uploadSeconds = []float64{0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 900}

func (uh *uploadHTTPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	uploadTracer := uh.tp.Tracer(uploadTraceName)
	ctx, span := uploadTracer.Start(r.Context(), r.Method)
	defer span.End()

	logger := slog.With("url", r.URL)

	if r.Method == http.MethodGet {
		crutime := time.Now().Unix()
		h := sha256.New()
		if _, err := io.WriteString(h, strconv.FormatInt(crutime, 10)); err != nil {
			slog.Error("failed to write upload token seed to hash", "crutime", crutime, "error", err)
		}
		token := fmt.Sprintf("%x", h.Sum(nil))

		params := struct {
			UploadHTTPPath     string
			UploadToken        string
			UploadFileFormName string
			ApplicationVersion string
		}{uh.uploadHTTPPath, token, uploadFileFormName, internal.Version()}

		if err := uh.tmpl.Execute(w, params); err != nil {
			logger.Error("cannot execute upload.html template.", "error", err)
		}
	} else {
		var resp uploadResponse
		start := time.Now()
		result := uploadFailed
		defer func() {
			span.SetAttributes(attribute.String("result", result))
			uh.requestDuration.Record(context.WithoutCancel(ctx), time.Since(start).Seconds(), metric.WithAttributes(attribute.String("result", result)))
		}()

		if !sameOrigin(r, nil) {
			result = uploadRejected
			resp.Error = fmt.Errorf("forbidden: cross-origin upload requests are not allowed")
			writeUploadResponse(w, resp, http.StatusForbidden, logger, span)
			return
		}

		ctx, childSpan := uploadTracer.Start(ctx, "ParseMultipartForm")
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			result = uploadRejected
			resp.Error = fmt.Errorf("InternalError: cannot parse multi-part form")
			writeUploadResponse(w, resp, http.StatusBadRequest, logger, childSpan)
			childSpan.End()
			return
		}

		childSpan.End()
		m := r.MultipartForm
		files := m.File[uploadFileFormName]
		for i := range files {
			fileName := sanitizeFileName(files[i].Filename)
			span.AddEvent("create file", trace.WithAttributes(attribute.String("filename", fileName)))

			localPath, err := uh.processUploadedFile(ctx, files[i], fileName)
			if err != nil {
				resp.Error = err
				writeUploadResponse(w, resp, http.StatusInternalServerError, logger, span)
				return
			}
			logger.Info("Upload Complete", "fileName", fileName, "localPath", localPath)
		}

		result = uploadOK
		resp.Success = true
		writeUploadResponse(w, resp, http.StatusOK, logger, span)
	}
}

// processUploadedFile stores one uploaded file in the upload directory and
// returns its local path. It closes both file handles when it returns, so a
// multi-file upload never holds every file open until the request ends.
func (uh *uploadHTTPHandler) processUploadedFile(ctx context.Context, fh *multipart.FileHeader, fileName string) (string, error) {
	ctx, span := uh.tp.Tracer(uploadTraceName).Start(ctx, "upload.file", trace.WithAttributes(attribute.String("filename", fileName)))
	defer span.End()

	file, err := fh.Open()
	if err != nil {
		return "", fmt.Errorf("InternalError: Cannot download file (%s), %w", fileName, err)
	}
	defer func() {
		if err := file.Close(); err != nil {
			slog.Error("failed to close uploaded multipart file", "fileName", fileName, "error", err)
		}
	}()

	localPath := filepath.Join(uh.uploadDirectory, fileName)

	if err := ensureDirs(localPath); err != nil {
		return "", fmt.Errorf("InternalError: Cannot create directory to store file (%s), %w", uh.uploadDirectory, err)
	}

	f, err := os.Create(filepath.Clean(localPath)) // #nosec G703 -- fileName is sanitizeFileName's, which drops every path it is not made of
	if err != nil {
		return "", fmt.Errorf("InternalError: Cannot create file (%s), %w", localPath, err)
	}
	defer func() {
		if err := f.Close(); err != nil {
			slog.Error("failed to close uploaded destination file", "localPath", localPath, "error", err)
		}
	}()

	bytesWritten, err := io.Copy(f, file)
	if err != nil {
		return "", fmt.Errorf("InternalError: Cannot write file (%s), %w", localPath, err)
	}
	span.SetAttributes(attribute.Int64("bytesWritten", bytesWritten))
	uh.uploadedBytesTotal.Add(ctx, bytesWritten)
	uh.uploadedFilesTotal.Add(ctx, 1)
	return localPath, nil
}

func newUploadHandler(mc *monitoringContext, uploadHTTPPath string, uploadDirectory string) (http.Handler, error) {
	m := mc.getMeterProvider().Meter("upload")

	uploadedBytesTotal, err := m.Int64Counter("uploaded_bytes_total", metric.WithDescription("Number of bytes uploaded."), metric.WithUnit("bytes"))
	if err != nil {
		return nil, err
	}
	uploadedFilesTotal, err := m.Int64Counter("uploaded_files_total", metric.WithDescription("Number of files uploaded."))
	if err != nil {
		return nil, err
	}
	requestDuration, err := m.Float64Histogram("upload_request_duration_seconds",
		metric.WithDescription("How long an upload request took, receiving the files included, by result (ok, rejected, failed)."),
		metric.WithUnit("s"), metric.WithExplicitBucketBoundaries(uploadSeconds...))
	if err != nil {
		return nil, err
	}
	tmpl, err := createTemplate(uploadHTML)
	if err != nil {
		return nil, err
	}
	return &uploadHTTPHandler{
		requestDuration:    requestDuration,
		tp:                 mc.getTraceProvider(),
		uploadHTTPPath:     uploadHTTPPath,
		uploadDirectory:    uploadDirectory,
		uploadedBytesTotal: uploadedBytesTotal,
		uploadedFilesTotal: uploadedFilesTotal,
		tmpl:               tmpl,
	}, nil
}

func writeUploadResponse(w http.ResponseWriter, resp uploadResponse, statusCode int, logger *slog.Logger, span trace.Span) {
	if resp.Error != nil {
		logger.Warn("Upload error", "error", resp.Error)
		span.RecordError(resp.Error)
	} else {
		logger.Debug("Upload Successful")
	}
	data, err := json.Marshal(resp)
	if err != nil {
		http.Error(w, "Malformed server response.", http.StatusInternalServerError)
		logger.Warn("Cannot marshal upload JSON response", "error", err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(statusCode)
	if _, err := w.Write(data); err != nil {
		logger.Warn("cannot write upload response", "error", err)
	}
}
