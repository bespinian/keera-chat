// Package server wires Keera Chat together and runs it.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/bespinian/keera-chat/internal/chat"
	"github.com/bespinian/keera-chat/internal/config"
	"github.com/bespinian/keera-chat/internal/gateway"
	"github.com/bespinian/keera-chat/internal/secret"
	"github.com/bespinian/keera-chat/internal/version"
)

// Run starts Keera Chat and blocks until SIGINT or SIGTERM.
func Run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	log := newLogger(cfg)

	box, err := secret.New(cfg.SecretKey)
	if err != nil {
		return err
	}
	gw := gateway.New(cfg.GatewayInternalURL)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Not fatal: chat may start before the gateway.
	check, cancel := context.WithTimeout(ctx, 5*time.Second)
	if _, err := gw.AuthConfig(check); err != nil {
		log.Warn("Keera Gateway does not answer yet; sign-ins will fail until it does",
			"gateway_internal_url", cfg.GatewayInternalURL, "error", err)
	}
	cancel()

	app := chat.New(chat.Options{
		PublicURL:     cfg.PublicURL,
		GatewayURL:    cfg.GatewayURL,
		SecureCookies: cfg.SecureCookies,
		MaxBodyBytes:  cfg.MaxBodyBytes,

		AgentsInternalURL: cfg.AgentsInternalURL,
	}, gw, box, log)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           app.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		// Enough for a message with images on a slow line.
		ReadTimeout: 2 * time.Minute,
		// Streamed replies lift this themselves.
		WriteTimeout: time.Minute,
		IdleTimeout:  2 * time.Minute,
	}

	errc := make(chan error, 1)
	go func() {
		log.Info("Keera Chat is listening", "addr", cfg.Addr, "public_url", cfg.PublicURL,
			"gateway_url", cfg.GatewayURL, "version", version.String())
		if !strings.HasPrefix(cfg.PublicURL, "http://127.") && !strings.HasPrefix(cfg.PublicURL, "http://[::1]") {
			log.Info("the gateway must allow this address to sign in; set KEERA_CHAT_URL on Keera Gateway to it",
				"public_url", cfg.PublicURL)
		}
		errc <- srv.ListenAndServe()
	}()

	select {
	case err := <-errc:
		return fmt.Errorf("listening on %s: %w", cfg.Addr, err)
	case <-ctx.Done():
	}

	log.Info("shutting down")
	// Give streaming replies time to finish.
	shutdown, cancelShutdown := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelShutdown()
	if err := srv.Shutdown(shutdown); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

func newLogger(cfg config.Config) *slog.Logger {
	var level slog.Level
	// config.Load already validated it.
	_ = level.UnmarshalText([]byte(cfg.LogLevel))
	opts := &slog.HandlerOptions{Level: level}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, opts))
}
