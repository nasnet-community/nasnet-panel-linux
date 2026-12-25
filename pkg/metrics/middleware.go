package metrics

import (
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// knownMethods keeps made-up methods from each creating a series.
var knownMethods = map[string]bool{
	"GET": true, "HEAD": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true, "OPTIONS": true,
}

// GinMiddleware returns a Gin middleware that instruments HTTP requests.
// basePath is cut from the path label: it is the panel's secret.
func GinMiddleware(basePath string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !Enabled.Load() {
			c.Next()
			return
		}
		HTTPRequestsInFlight.Inc()
		start := time.Now()

		c.Next()

		HTTPRequestsInFlight.Dec()

		status := strconv.Itoa(c.Writer.Status())
		// the route, never the address asked for
		path := strings.TrimPrefix(c.FullPath(), basePath)
		if path == "" {
			path = "/unknown"
		}
		method := c.Request.Method
		if !knownMethods[method] {
			method = "OTHER"
		}
		elapsed := time.Since(start).Seconds()

		HTTPRequestsTotal.WithLabelValues(method, path, status).Inc()
		HTTPRequestDuration.WithLabelValues(method, path, status).Observe(elapsed)
	}
}
