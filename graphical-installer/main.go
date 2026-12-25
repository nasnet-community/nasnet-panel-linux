package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed frontend/dist/logo.png
var logo []byte

func main() {
	app := NewApp()
	err := wails.Run(&options.App{
		Title:     "NasNet Panel Linux Installer",
		Width:     960,
		Height:    700,
		MinWidth:  760,
		MinHeight: 560,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		OnStartup: app.startup,
		Bind: []any{
			app,
		},
		EnableDefaultContextMenu: true,
		Linux: &linux.Options{
			Icon:        logo,
			ProgramName: "nasnet-panel-linux-installer",
			// what Wails picks without these options; other settings show a blank window on some drivers
			WebviewGpuPolicy: linux.WebviewGpuPolicyNever,
		},
	})
	if err != nil {
		log.Fatal(err)
	}
}
