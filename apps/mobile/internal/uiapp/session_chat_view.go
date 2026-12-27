package uiapp

import (
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

// renderSessionChatOverlay renders the full-screen interactive workspace Agent session chat
// (matching Orca's SessionScreen & TinadecOffice Desktop conversation view):
//   - Top nav bar with back, session title, project icon+name, model & live status
//   - Inline pending tool-approval cards (Approve / Reject via /api/v1/approvals/:id/decision)
//   - Editorial Markdown transcript (assistant replies full-width, user messages on right)
//   - Floating composer bar posting directly to POST /api/v1/sessions/:id/messages
func renderSessionChatOverlay(a *store.AppState, pal MonetPalette, mat MaterialMode, sess *store.OpenSessionChat) {
	safe := ui.Current().SafeArea()
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Background(pal.ChatCanvas)).Children(func() {
		// Clean Orca-style 52px top nav bar extending behind the top notch / status bar.
		ui.Column().Style(s.Width(s.Fill), s.Background(pal.ChatCanvas)).Children(func() {
			ui.Row().Style(
				s.Direction(s.Horizontal),
				s.Align(s.Center),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Of(
						s.MinHeight(52+in.Top),
						s.Padding(in.Top, 12+in.Right, 0, 6+in.Left),
					)
				}),
				s.Gap(6),
			).Children(func() {
				iconPillButton(pal, mat, iconBack, i18n.T("返回", "Back"), false, func() {
					a.CloseSessionChat()
				})
				ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
					ui.Text(sess.Title).Style(
						s.FontSize(16),
						s.FontWeight(s.Semibold),
						s.TextColor(pal.Text),
						s.MaxLines(1),
					)
					ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(5)).Children(func() {
						ui.Icon(projectIconSVG(sess.ProjectIcon)).Style(
							s.Width(12), s.Height(12),
							s.TextColor(projectColorTint(pal, sess.ProjectColor)),
							s.NoShrink(true),
						)
						sub := sess.ProjectName
						if sess.Model != "" {
							sub += " · " + sess.Model
						}
						sub += " · " + statusLabel(sess.Status)
						ui.Text(sub).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
					})
				})
				iconPillButton(pal, mat, iconRefresh, i18n.T("刷新", "Refresh"), false, func() {
					go a.ReloadOpenSession()
				})
			})
			ui.Box().Style(s.Height(1), s.Width(s.Fill), s.Background(pal.Border))
		})

		// Scrollable transcript + inline tool approval cards with floating Liquid Glass composer.
		ui.Box().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
			ui.ScrollView().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
				ui.Column().Style(
					s.Width(s.Fill),
					s.Dynamic(func() s.Attr {
						in := safe.Get()
						return s.Padding(16, 16+in.Right, 92+in.Bottom, 16+in.Left)
					}),
					s.Gap(16),
				).Children(func() {
				// Pending tool approvals for this session.
				for _, apr := range a.SessionApprovals.Get() {
					if apr.Status != "pending" {
						continue
					}
					apr := apr
					ui.Column().Style(
						s.Padding(14),
						s.Gap(10),
						s.Radius(16),
						s.Background(pal.AnswerCardBg),
						s.BorderWidth(1),
						s.BorderColor(pal.AnswerCardBorder),
						cardEnterTransition(0),
					).Children(func() {
						ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
							ui.Box().Style(s.Width(8), s.Height(8), s.Radius(4), s.Background(pal.NeedsYou))
							title := i18n.T("等待批准操作", "Approval required")
							if apr.ToolName != "" {
								title += " · " + apr.ToolName
							}
							ui.Text(title).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.NeedsYou))
						})
						if apr.Summary != "" {
							ui.Text(apr.Summary).Style(s.FontSize(15), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text))
						}
						if apr.Command != "" {
							ui.Box().Style(
								s.Padding(10, 12),
								s.Radius(10),
								s.Background(pal.Canvas),
								s.BorderWidth(1),
								s.BorderColor(pal.Border),
							).Children(func() {
								ui.Text(apr.Command).Style(s.FontSize(13), s.TextColor(pal.Muted))
							})
						}
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
							actionButton(pal, i18n.T("批准执行", "Approve"), iconCheck, true, false, func() {
								if a.HapticsEnabled.Peek() {
									mygo.Haptics.Medium()
								}
								go func() { _ = a.DecideSessionApproval(apr.ID, "approved") }()
							})
							actionButton(pal, i18n.T("拒绝", "Deny"), iconClose, false, true, func() {
								if a.HapticsEnabled.Peek() {
									mygo.Haptics.Light()
								}
								go func() { _ = a.DecideSessionApproval(apr.ID, "rejected") }()
							})
						})
					})
				}

				msgs := a.SessionMessages.Get()
				if len(msgs) == 0 {
					ui.Column().Style(s.Padding(36, 12), s.Align(s.Center), s.Gap(6)).Children(func() {
						ui.Text(i18n.T("直接和这个工作区会话对话", "Message this workspace session directly")).Style(
							s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text),
						)
						ui.Text(i18n.T("在下方输入任务、追问或指令，会直接发送到桌面端对应的 Agent 会话。", "Send instructions or follow-ups below — messages go straight to the desktop Agent session.")).Style(
							s.FontSize(13), s.TextColor(pal.Muted),
						)
					})
					return
				}

				msgFontSize := float32(a.ChatFontSize.Get())
				if msgFontSize < 13 {
					msgFontSize = 15
				}
				userFg := pal.Text
				if !pal.Dark || pal.PresetID != "neutral" {
					userFg = pal.OnPrimary
				}

				for _, msg := range msgs {
					msg := msg
					isUser := msg.Role == "user"
					if isUser {
						ui.Column().Style(
							s.Width(s.Fill),
							s.Align(s.End),
							messageEnterTransition(true),
						).Key(msg.ID).Children(func() {
							ui.Box().Style(
								s.MaxWidth(320),
								s.Padding(10, 14),
								s.Radius(16),
								s.Background(pal.UserBubble),
								s.BorderWidth(1),
								s.BorderColor(pal.Border),
							).Children(func() {
								ui.Text(msg.Content).Style(s.FontSize(msgFontSize), s.TextColor(userFg))
							})
						})
					} else {
						// Editorial full-width assistant response (matches Orca & TinadecOffice desktop).
						ui.Column().Style(
							s.Width(s.Fill),
							s.Gap(4),
							messageEnterTransition(false),
						).Key(msg.ID).Children(func() {
							author := i18n.T("Agent", "Agent")
							if msg.Model != "" {
								author = msg.Model
							}
							ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
								ui.Text(author).Style(s.FontSize(12), s.FontWeight(s.Semibold), s.TextColor(pal.Muted))
								if !msg.CreatedAt.IsZero() {
									ui.Text(msg.CreatedAt.Format("15:04")).Style(s.FontSize(11), s.TextColor(pal.Subtle))
								}
							})
							markdown.View(msg.Content, &markdown.Options{PreserveLineBreaks: true})
						})
					}
				}
			})
		})

			// Floating Liquid Glass / Acrylic / Solid composer capsule — clears the home indicator
			// and automatically lifts right above the mobile soft keyboard when typing.
			composer := ui.Row().Style(
				s.Position(s.Absolute),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Of(
						s.Left(12+in.Left),
						s.Right(12+in.Right),
						s.Bottom(10+in.Bottom),
					)
				}),
				s.Direction(s.Horizontal),
				s.Align(s.Center),
				s.Padding(6, 6, 6, 14),
				s.Gap(8),
				s.Radius(26),
			)
			applyChromeMaterial(composer, pal, mat, s.Color{}, true)
			composer.Children(func() {
				send := func() {
					draft := a.SessionDraft.Peek()
					if draft == "" {
						return
					}
					if a.HapticsEnabled.Peek() {
						mygo.Haptics.Light()
					}
					go func() { _ = a.SendSessionMessage(draft) }()
				}
				ui.TextInput(a.SessionDraft).
					Placeholder(i18n.T("给会话发消息…", "Message session…")).
					OnSubmit(send).
					Style(
						s.Grow(1),
						s.Padding(8, 4),
						s.Background(s.Transparent),
						s.BorderWidth(0),
						s.TextColor(pal.Text),
						s.FontSize(15),
					)
				iconPillButton(pal, mat, iconSend, i18n.T("发送", "Send"), true, send)
			})
		})
	})
}
