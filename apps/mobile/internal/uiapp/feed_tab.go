package uiapp

import (
	"fmt"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/peer"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderFeedTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	ui.ScrollView().
		Style(s.Width(s.Fill), s.Height(s.Fill)).
		PullToRefresh(a.Refreshing, func() { go a.RefreshAll() }).
		Children(func() {
			ui.Column().Style(s.Width(s.Fill), s.Padding(0, 0, 114, 0)).Children(func() {
				pageHeader(pal, i18n.T("动态", "Feed"), func() {
					ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
						iconPillButton(pal, mat, iconQR, i18n.T("配对电脑", "Pair"), false, func() {
							a.PairSheetOpen.Set(true)
						})
						iconPillButton(pal, mat, iconSettings, i18n.T("设置", "Settings"), false, func() {
							a.OpenSettings("root")
						})
					})
				})

				snap := a.Snapshot.Get()
				if snap.BlockedHost != nil {
					renderProtocolBlockBanner(pal, snap.BlockedHost)
				}

				if len(snap.Hosts) == 0 {
					renderUnpairedHome(a, pal, mat)
					return
				}

				cardIdx := 0
				botsCount := len(snap.BotRows)
				if botsCount > 0 {
					shown := min(botsCount, 3)
					aside := ""
					if botsCount > 3 {
						aside = i18n.T("查看全部伙伴", "See all bots")
					}
					sectionHeading(pal, i18n.T("伙伴", "Bots"), botsCount, aside, func() {
						a.ActiveTab.Set(store.TabBots)
					})
					cardGroup(pal, mat, cardIdx, func() {
						for i := 0; i < shown; i++ {
							if i > 0 {
								rowDivider(pal)
							}
							renderBotListRow(a, pal, snap.BotRows[i])
						}
					})
					cardIdx++
				}

				totalPending := len(snap.PendingMandates) + len(snap.PendingRecruits)
				if totalPending > 0 {
					sectionHeading(pal, i18n.T("待你审批", "Needs approval"), totalPending, "", nil)
					cardGroup(pal, mat, cardIdx, func() {
						first := true
						for _, m := range snap.PendingMandates {
							if !first {
								rowDivider(pal)
							}
							first = false
							m := m
							hostID := hostIDForCompanion(snap, m.CompanionID)
							ui.Column().Style(s.Padding(14), s.Gap(8)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
									ui.Icon(iconSparkle).Style(s.Width(14), s.Height(14), s.TextColor(pal.Warning))
									ui.Text(i18n.T("授权申请 · ", "Mandate · ") + m.Action).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.Warning))
								})
								if m.Summary != nil && *m.Summary != "" {
									ui.Text(*m.Summary).Style(s.FontSize(13), s.TextColor(pal.Text))
								}
								ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
									actionButton(pal, i18n.T("批准", "Approve"), iconCheck, true, false, func() {
										go func() { _ = a.DecideMandate(hostID, m.CompanionID, m.ID, "approved", m.Revision) }()
									})
									actionButton(pal, i18n.T("拒绝", "Deny"), iconClose, false, true, func() {
										go func() { _ = a.DecideMandate(hostID, m.CompanionID, m.ID, "denied", m.Revision) }()
									})
								})
							})
						}
						for _, r := range snap.PendingRecruits {
							if !first {
								rowDivider(pal)
							}
							first = false
							r := r
							hostID := hostIDForCompanion(snap, r.ProposerID)
							ui.Column().Style(s.Padding(14), s.Gap(8)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
									ui.Icon(iconUsers).Style(s.Width(14), s.Height(14), s.TextColor(pal.Primary))
									ui.Text(i18n.T("招募提议 · ", "Recruitment · ") + r.Name).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.Primary))
								})
								if r.Rationale != nil && *r.Rationale != "" {
									ui.Text(*r.Rationale).Style(s.FontSize(13), s.TextColor(pal.Text))
								}
								ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
									actionButton(pal, i18n.T("批准招募", "Approve"), iconCheck, true, false, func() {
										go func() { _ = a.DecideRecruitment(hostID, r.ID, "approved", r.Revision) }()
									})
									actionButton(pal, i18n.T("拒绝", "Deny"), iconClose, false, true, func() {
										go func() { _ = a.DecideRecruitment(hostID, r.ID, "denied", r.Revision) }()
									})
								})
							})
						}
					})
					cardIdx++
				}

				if len(snap.AgentRows) > 0 {
					shown := min(len(snap.AgentRows), 3)
					sectionHeading(pal, i18n.T("活跃会话", "Active agents"), len(snap.AgentRows), i18n.T("全部", "See all"), func() {
						a.ActiveTab.Set(store.TabAgents)
					})
					cardGroup(pal, mat, cardIdx, func() {
						for i := 0; i < shown; i++ {
							if i > 0 {
								ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							}
							renderAgentRow(a, pal, snap.AgentRows[i], true)
						}
					})
					cardIdx++
				}

				sectionHeading(pal, i18n.T("已配对电脑", "Computers"), len(snap.Hosts), i18n.T("+ 配对", "+ Pair"), func() {
					a.PairSheetOpen.Set(true)
				})
				cardGroup(pal, mat, cardIdx, func() {
					for i, h := range snap.Hosts {
						if i > 0 {
							rowDivider(pal)
						}
						h := h
						st := snap.HostStates[h.ID]
						status := "disconnected"
						if st != nil {
							status = st.Status
						}
						dotAct := "idle"
						if status == "connected" {
							dotAct = "running"
						} else if status == "blocked" {
							dotAct = "failed"
						}
						subtitle := h.Address() + " · " + status
						if st != nil && st.Status == "connected" && st.ActiveRoute != "" {
							subtitle = fmt.Sprintf("%s (%dms)", peer.RouteLabel(st.ActiveRoute, i18n.Current() == i18n.ZhCN), st.RTTMs)
						}
						if h.Role != "" {
							subtitle += " · " + h.Role
						}
						ui.Row().Style(
							s.Direction(s.Horizontal),
							s.Align(s.Center),
							s.Padding(12, 14),
							s.Gap(12),
							rowPressTransition(pal),
						).Children(func() {
							ui.Box().Style(
								s.Width(40), s.Height(40), s.Radius(13),
								s.Background(pal.Raised),
								s.Align(s.Center), s.Justify(s.Center), s.NoShrink(true),
							).Children(func() {
								ui.Icon(iconMonitor).Style(s.Width(20), s.Height(20), s.TextColor(pal.Text))
								ui.Box().Style(s.Position(s.Absolute), s.Right(-2), s.Bottom(-2)).Children(func() {
									renderLiveStatusDot(pal, dotAct, status != "connected", 11)
								})
							})
							ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
								ui.Text(h.Name).Style(s.FontSize(15), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.MaxLines(1))
								ui.Text(subtitle).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
							})
							iconPillButton(pal, mat, iconTrash, i18n.T("移除", "Remove"), false, func() {
								mygo.Haptics.Light()
								a.RemoveHost(h.ID)
							})
						})
					}
				})
				cardIdx++

				if len(snap.RecentActivity) > 0 {
					shown := min(len(snap.RecentActivity), 6)
					sectionHeading(pal, i18n.T("最近动态", "Recent activity"), len(snap.RecentActivity), "", nil)
					cardGroup(pal, mat, cardIdx, func() {
						for i := 0; i < shown; i++ {
							if i > 0 {
								ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
							}
							act := snap.RecentActivity[i]
							summary := act.Kind
							if act.Summary != nil && *act.Summary != "" {
								summary = *act.Summary
							}
							ui.Column().Style(s.Padding(12, 14), s.Gap(3)).Children(func() {
								ui.Text(summary).Style(s.FontSize(13), s.TextColor(pal.Text), s.MaxLines(2))
								ui.Text(fmt.Sprintf("#%d · %s", act.Seq, act.CreatedAt.Format("15:04"))).Style(s.FontSize(11), s.TextColor(pal.Subtle))
							})
						}
					})
				}
			})
		})
}

func renderUnpairedHome(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	emptyState(
		pal, mat, iconQR,
		i18n.T("连接你的 TinadecOffice", "Pair your TinadecOffice"),
		i18n.T("扫描桌面端设置里的配对二维码，或粘贴 tinadec://pair 配对码。也可以先启动本地演示主机体验完整伙伴流程。", "Scan the pairing QR code from desktop Settings, or paste a tinadec://pair URI. You can also launch the local mock host to try the companion flow right away."),
		i18n.T("配对电脑", "Pair computer"),
		func() { a.PairSheetOpen.Set(true) },
	)
	ui.Row().Style(s.Direction(s.Horizontal), s.Justify(s.Center), s.Padding(0, 16)).Children(func() {
		actionButton(pal, i18n.T("启动本地演示主机 (mTLS Mock)", "Launch local demo host (mTLS Mock)"), iconPlay, false, false, func() {
			go func() {
				if err := a.StartDemoHost(); err != nil {
					a.Post(func() { a.Toast.Set(err.Error()) })
				}
			}()
		})
	})
}

func renderProtocolBlockBanner(pal MonetPalette, blocked *store.HostState) {
	ui.Column().Style(
		s.Margin(8, 14),
		s.Padding(14),
		s.Gap(6),
		s.Background(s.RGBA(pal.Danger.R, pal.Danger.G, pal.Danger.B, 0.14)),
		s.BorderWidth(1),
		s.BorderColor(pal.Danger),
		s.Radius(14),
		cardEnterTransition(0),
	).Children(func() {
		ui.Text(i18n.T("协议版本不兼容", "Protocol mismatch")).Style(s.FontSize(14), s.FontWeight(s.Bold), s.TextColor(pal.Danger))
		ui.Text(fmt.Sprintf("%s · v%d.%d (client v%d.%d): %s",
			blocked.Record.Name, blocked.Compat.DesktopMajor, blocked.Compat.DesktopMinor,
			blocked.Compat.ClientMajor, blocked.Compat.ClientMinor, blocked.Compat.BlockingReason,
		)).Style(s.FontSize(12), s.TextColor(pal.Text))
	})
}

func hostIDForCompanion(snap store.Snapshot, companionID string) string {
	for _, row := range snap.BotRows {
		if row.CompanionID == companionID {
			return row.HostID
		}
	}
	if len(snap.Hosts) > 0 {
		return snap.Hosts[0].ID
	}
	return ""
}
