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

// renderFeedTab follows Orca Mobile's iconic Feed layout:
//   - Crisp 52px header ("动态" + single borderless Settings icon)
//   - Horizontal companion avatar strip (MobileHomeBotStrip) with circular synced avatars
//   - Pending approvals ("待你审批") with inline Approve / Deny cards
//   - Active workspace sessions ("活跃会话") — clean icon-less rows opening interactive Session Chat
//   - Paired computers ("电脑") with "+ 配对一台电脑" action row at the bottom
func renderFeedTab(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	safe := ui.Current().SafeArea()
	ui.ScrollView().
		Style(s.Width(s.Fill), s.Height(s.Fill)).
		PullToRefresh(a.Refreshing, func() { go a.RefreshAll() }).
		Children(func() {
			ui.Column().Style(
				s.Width(s.Fill),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Padding(0, in.Right, 108+in.Bottom, in.Left)
				}),
			).Children(func() {
				pageHeader(pal, i18n.T("动态", "Feed"), func() {
					iconPillButton(pal, mat, iconSettings, i18n.T("设置", "Settings"), false, func() {
						a.OpenSettings("root")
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

				// 1. Horizontal Companion Avatar Strip (Orca MobileHomeBotStrip).
				if len(snap.BotRows) > 0 {
					renderHomeBotStrip(a, pal, snap.BotRows)
				}

				cardIdx := 0

				// 2. Needs you / Pending approvals (Mandates & Recruitments).
				totalPending := len(snap.PendingMandates) + len(snap.PendingRecruits)
				if totalPending > 0 {
					sectionHeading(pal, i18n.T("待你审批", "Needs you"), totalPending, "", nil)
					cardGroup(pal, mat, cardIdx, func() {
						first := true
						for _, m := range snap.PendingMandates {
							if !first {
								insetDivider(pal, 16)
							}
							first = false
							m := m
							hostID := hostIDForCompanion(snap, m.CompanionID)
							ui.Column().Style(s.Padding(14, 16), s.Gap(10)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(7)).Children(func() {
									ui.Box().Style(s.Width(8), s.Height(8), s.Radius(4), s.Background(pal.NeedsYou))
									ui.Text(i18n.T("授权申请 · ", "Mandate · ") + m.Action).Style(
										s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.NeedsYou),
									)
								})
								if m.Summary != nil && *m.Summary != "" {
									ui.Text(*m.Summary).Style(s.FontSize(15), s.TextColor(pal.Text))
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
								insetDivider(pal, 16)
							}
							first = false
							r := r
							hostID := hostIDForCompanion(snap, r.ProposerID)
							ui.Column().Style(s.Padding(14, 16), s.Gap(10)).Children(func() {
								ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(7)).Children(func() {
									ui.Box().Style(s.Width(8), s.Height(8), s.Radius(4), s.Background(pal.AccentBlue))
									ui.Text(i18n.T("招募提议 · ", "Recruitment · ") + r.Name).Style(
										s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.AccentBlue),
									)
								})
								if r.Rationale != nil && *r.Rationale != "" {
									ui.Text(*r.Rationale).Style(s.FontSize(15), s.TextColor(pal.Text))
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

				// 3. Active workspace Agent sessions (clean icon-less rows, tap to chat directly!).
				if len(snap.AgentRows) > 0 {
					shown := min(len(snap.AgentRows), 4)
					sectionHeading(pal, i18n.T("活跃会话", "Sessions"), len(snap.AgentRows), i18n.T("全部", "See all"), func() {
						a.ActiveTab.Set(store.TabAgents)
					})
					cardGroup(pal, mat, cardIdx, func() {
						for i := 0; i < shown; i++ {
							if i > 0 {
								insetDivider(pal, 34)
							}
							renderAgentRow(a, pal, snap.AgentRows[i], true)
						}
					})
					cardIdx++
				}

				// 4. Computers (Orca MobileHomeHostList: clean status rows + "+ Pair a computer" footer).
				sectionHeading(pal, i18n.T("电脑", "Computers"), len(snap.Hosts), "", nil)
				cardGroup(pal, mat, cardIdx, func() {
					for i, h := range snap.Hosts {
						if i > 0 {
							insetDivider(pal, 38)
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
						subtitle := h.Address()
						if st != nil && st.Status == "connected" && st.ActiveRoute != "" {
							subtitle = fmt.Sprintf("%s · %dms", peer.RouteLabel(st.ActiveRoute, i18n.Current() == i18n.ZhCN), st.RTTMs)
						} else if status != "connected" {
							subtitle = i18n.T("未连接", "Offline") + " · " + h.Address()
						}
						ui.Row().Style(
							s.Direction(s.Horizontal),
							s.Align(s.Center),
							s.Padding(13, 16),
							s.Gap(12),
							s.Cursor(s.CursorPointer),
							rowPressTransition(pal),
						).Role(ui.RoleButton).Label(h.Name).Focusable().OnClick(func() {
							a.OpenSettings("network")
						}).Children(func() {
							renderLiveStatusDot(pal, dotAct, status != "connected", 9)
							ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
								ui.Text(h.Name).Style(s.FontSize(16), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text), s.MaxLines(1))
								ui.Text(subtitle).Style(s.FontSize(13), s.TextColor(pal.Muted), s.MaxLines(1))
							})
							ui.Icon(iconChevronRight).Style(s.Width(16), s.Height(16), s.TextColor(pal.Subtle))
						})
					}
					insetDivider(pal, 38)
					ui.Row().Style(
						s.Direction(s.Horizontal),
						s.Align(s.Center),
						s.Padding(13, 16),
						s.Gap(12),
						s.Cursor(s.CursorPointer),
						rowPressTransition(pal),
					).Role(ui.RoleButton).Label(i18n.T("配对一台电脑", "Pair a computer")).Focusable().OnClick(func() {
						a.PairSheetOpen.Set(true)
					}).Children(func() {
						ui.Icon(iconPlus).Style(s.Width(16), s.Height(16), s.TextColor(pal.AccentBlue))
						ui.Text(i18n.T("配对一台电脑", "Pair a computer")).Style(
							s.FontSize(15), s.FontWeight(s.Weight(500)), s.TextColor(pal.AccentBlue),
						)
					})
				})
				cardIdx++

				// 5. Recent activity (quiet concise feed).
				if len(snap.RecentActivity) > 0 {
					shown := min(len(snap.RecentActivity), 5)
					sectionHeading(pal, i18n.T("最近动态", "Activity"), len(snap.RecentActivity), "", nil)
					cardGroup(pal, mat, cardIdx, func() {
						for i := 0; i < shown; i++ {
							if i > 0 {
								insetDivider(pal, 16)
							}
							act := snap.RecentActivity[i]
							summary := act.Kind
							if act.Summary != nil && *act.Summary != "" {
								summary = *act.Summary
							}
							ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Padding(11, 16), s.Gap(10)).Children(func() {
								ui.Text(summary).Style(s.FontSize(14), s.TextColor(pal.Text), s.Grow(1), s.MaxLines(2))
								ui.Text(act.CreatedAt.Format("15:04")).Style(s.FontSize(12), s.TextColor(pal.Subtle), s.NoShrink(true))
							})
						}
					})
				}
			})
		})
}

// renderHomeBotStrip mirrors Orca Mobile's MobileHomeBotStrip: a calm horizontal row of circular
// synced companion portraits right below the Feed header for 1-tap access to any companion.
func renderHomeBotStrip(a *store.AppState, pal MonetPalette, rows []store.BotRow) {
	ui.Row().Style(
		s.Direction(s.Horizontal),
		s.Padding(6, 16, 4, 16),
		s.Gap(14),
		s.Overflow(s.Scroll),
	).Children(func() {
		for _, row := range rows {
			row := row
			ringColor := pal.Border
			if row.NeedsYou > 0 {
				ringColor = pal.NeedsYou
			} else if row.Activity == "thinking" {
				ringColor = pal.Success
			}
			ui.Column().Style(
				s.Width(76),
				s.Align(s.Center),
				s.Gap(6),
				s.NoShrink(true),
				s.Cursor(s.CursorPointer),
				s.Pressed(s.Opacity(0.7), s.Scale(0.95)),
				ui.Animate(&ui.Transition{Animation: springPress, Pose: true, Opacity: true}),
			).Role(ui.RoleButton).Label(row.Title).Focusable().OnClick(func() {
				if a.HapticsEnabled.Peek() {
					mygo.Haptics.Light()
				}
				go func() {
					if err := a.OpenBotRow(row); err != nil {
						a.Post(func() { a.Toast.Set(err.Error()) })
					}
				}()
			}).Children(func() {
				ui.Box().Style(
					s.Width(62),
					s.Height(62),
					s.Radius(31),
					s.BorderWidth(2),
					s.BorderColor(ringColor),
					s.Align(s.Center),
					s.Justify(s.Center),
				).Children(func() {
					if row.Kind == "group" {
						imgs := make([]ui.ImageSource, 0, len(row.MemberAvatars))
						for _, av := range row.MemberAvatars {
							imgs = append(imgs, a.AvatarImageFor(row.HostID, av))
						}
						companionFaceStack(pal, imgs, row.MemberAvatars, row.MemberNames, 52)
					} else {
						companionAvatar(pal, a.AvatarImageFor(row.HostID, row.Avatar), row.Avatar, row.CompanionID, row.Title, row.Activity, 54, row.Offline)
					}
					if row.NeedsYou > 0 {
						ui.Box().Style(s.Position(s.Absolute), s.Right(-2), s.Top(-2)).Children(func() {
							countPill(row.NeedsYou, pal.CountBadge, s.RGB(255, 255, 255))
						})
					}
				})
				ui.Text(row.Title).Style(
					s.FontSize(12),
					s.FontWeight(s.Weight(500)),
					s.TextColor(pal.Text),
					s.MaxLines(1),
				)
			})
		}
	})
}

func renderUnpairedHome(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	emptyState(
		pal, mat, iconQR,
		i18n.T("连接你的 TinadecOffice", "Pair your TinadecOffice"),
		i18n.T("扫描桌面端「互联与设备」里的配对二维码，或粘贴 tinadec://pair 链接；也可以先启动本地演示主机体验完整流程。", "Scan the pairing QR code in desktop Peer Devices, or paste a tinadec://pair URI. You can also launch the local demo host right away."),
		i18n.T("配对电脑", "Pair computer"),
		func() { a.PairSheetOpen.Set(true) },
	)
	ui.Row().Style(s.Direction(s.Horizontal), s.Justify(s.Center), s.Padding(0, 16)).Children(func() {
		actionButton(pal, i18n.T("启动本地演示主机", "Launch local demo host"), iconPlay, false, false, func() {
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
		s.Margin(8, 16),
		s.Padding(14),
		s.Gap(6),
		s.Background(s.RGBA(pal.Danger.R, pal.Danger.G, pal.Danger.B, 0.12)),
		s.BorderWidth(1),
		s.BorderColor(pal.Danger),
		s.Radius(14),
		cardEnterTransition(0),
	).Children(func() {
		ui.Text(i18n.T("协议版本不兼容", "Protocol mismatch")).Style(s.FontSize(15), s.FontWeight(s.Semibold), s.TextColor(pal.Danger))
		ui.Text(fmt.Sprintf("%s · v%d.%d (client v%d.%d): %s",
			blocked.Record.Name, blocked.Compat.DesktopMajor, blocked.Compat.DesktopMinor,
			blocked.Compat.ClientMajor, blocked.Compat.ClientMinor, blocked.Compat.BlockingReason,
		)).Style(s.FontSize(13), s.TextColor(pal.Text))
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
