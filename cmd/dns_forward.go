package cmd

import (
	"os/signal"
	"syscall"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
	"github.com/spf13/cobra"
)

// newDNSForwardCmd is what nasnet-dns.service runs. Nobody types it.
func newDNSForwardCmd() *cobra.Command {
	var conf, socket string
	var check bool
	c := &cobra.Command{
		Use:    "dns-forward",
		Short:  "Ask the DNS servers chosen for the home",
		Hidden: true,
		Args:   cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			cfg, err := dnsforward.LoadConfig(conf)
			if err != nil || check {
				return err
			}
			f, err := dnsforward.New(cfg, dnsforward.Options{
				NamesPath: system.DNSForwardNames(conf), StatusSocket: socket})
			if err != nil {
				return err
			}
			ctx, stop := signal.NotifyContext(cmd.Context(), syscall.SIGTERM, syscall.SIGINT)
			defer stop()
			return f.Run(ctx)
		},
	}
	c.Flags().StringVar(&conf, "config", "", "settings the panel wrote")
	c.Flags().StringVar(&socket, "socket", "", "where to answer how the servers do")
	c.Flags().BoolVar(&check, "check", false, "only say whether the settings can be used")
	_ = c.MarkFlagRequired("config")
	return c
}
