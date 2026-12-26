package main

import (
	"log"
	"os"
	"slices"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/plugins/automation"
	"github.com/tinadec/office-mobile/internal/store"
	"github.com/tinadec/office-mobile/internal/uiapp"
)

func main() {
	mygo.Theme.SetSource(mygo.ThemeDark)
	appState := store.NewAppState(store.MyGoSecrets{})
	mygo.KeepState(appState)

	if slices.Contains(os.Args[1:], "--demo") || os.Getenv("TINADEC_DEMO") == "1" {
		if err := appState.StartDemoHost(); err != nil {
			log.Printf("demo host failed: %v", err)
		}
	}

	mygo.App.OnOpenURL(func(u string) {
		appState.HandleOpenURL(u)
	})
	mygo.App.WhenReady(func() {
		uiapp.Launch(appState)
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
	appState.Close()
}
