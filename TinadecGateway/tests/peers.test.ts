// Bun's directory filter is not recursive on every supported Windows runner.
// Keep the peer suite explicit so CI cannot silently omit the protocol tests.
import './peers/peerTransport.test.ts'
import './peers/peerPolicy.test.ts'
import './peers/peerProxyIntegration.test.ts'
import './peers/peerRelayServer.test.ts'
import './peers/peerRelayE2E.test.ts'
import './peers/peerRelayMitm.test.ts'
import './peers/peerRelayTransportChannel.test.ts'
import './peers/peerDevServerTunnel.e2e.test.ts'
import './peers/peerDevServerTunnel.policy.test.ts'
import './peers/peerDevServerTunnel.security.test.ts'
import './peers/peerDevServerTunnel.lifecycle.test.ts'
