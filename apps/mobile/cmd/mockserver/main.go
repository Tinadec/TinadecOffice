// Command mockserver launches a standalone TinadecOffice tinadec-peer-http/1 mTLS mock server
// so mobile UI and protocol development can run without a full desktop/Core stack.
package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/tinadec/office-mobile/internal/mock"
)

func main() {
	code := os.Getenv("TINADEC_MOCK_PAIRING_CODE")
	if code == "" {
		code = "123456"
	}
	addr := os.Getenv("TINADEC_MOCK_ADDR")
	if addr == "" {
		addr = "127.0.0.1:48735"
	}
	srv, err := mock.NewServer(code)
	if err != nil {
		log.Fatalf("create mock server: %v", err)
	}
	bound, err := srv.StartTLS(addr)
	if err != nil {
		log.Fatalf("listen %s: %v", addr, err)
	}
	payload := srv.PairingPayload()
	fmt.Printf("TinadecOffice mock peer listening on %s\n", bound)
	fmt.Printf("Pairing URI:\n%s\n", payload.FormatURI())

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	_ = srv.Close()
}
