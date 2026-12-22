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

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
)

func overlayURLProxy(target *url.URL, client *http.Client) *httputil.ReverseProxy {
	targetQuery := target.RawQuery
	rewrite := func(pr *httputil.ProxyRequest) {
		pr.Out.URL.Scheme = target.Scheme
		pr.Out.URL.Host = target.Host
		pr.Out.Host = target.Host
		if targetQuery == "" || pr.Out.URL.RawQuery == "" {
			pr.Out.URL.RawQuery = targetQuery + pr.Out.URL.RawQuery
		} else {
			pr.Out.URL.RawQuery = targetQuery + "&" + pr.Out.URL.RawQuery
		}
	}
	return &httputil.ReverseProxy{
		Rewrite:   rewrite,
		Transport: client.Transport,
	}
}

// newHTTPReverseProxy passes requests on to the server at httpPath. Each
// request to it is a client span under the request's own, which that
// server can continue, and is in the http_client_* metrics.
func newHTTPReverseProxy(httpPath string, mc *monitoringContext) (http.Handler, error) {
	if !isSupportedHTTP(httpPath) {
		return nil, fmt.Errorf("%s is not a valid HTTP server", httpPath)
	}

	transport := otelhttp.NewTransport(http.DefaultTransport,
		otelhttp.WithTracerProvider(mc.getTraceProvider()),
		otelhttp.WithMeterProvider(mc.getMeterProvider()),
		otelhttp.WithPropagators(tracePropagator))
	reverseProxy := overlayURLProxy(mustURLParse(httpPath), &http.Client{Transport: transport})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setRequestHandler(r, handlerProxy)
		reverseProxy.ServeHTTP(w, r)
	}), nil
}

// isSupportedHTTP tells whether filePath names a server to serve by proxying,
// which - like ufs, which opens anything without a scheme as a local file
// system - only a scheme says: a local folder whose name merely begins with
// the same letters ("httpdocs") is a folder.
func isSupportedHTTP(filePath string) bool {
	p := strings.ToLower(filePath)
	return strings.HasPrefix(p, "http://") || strings.HasPrefix(p, "https://")
}

func mustURLParse(u string) *url.URL {
	url, err := url.Parse(u)
	if err != nil {
		panic(err)
	}
	return url
}
