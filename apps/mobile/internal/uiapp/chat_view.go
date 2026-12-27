package uiapp

import (
	"fmt"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderChatOverlay(a *store.AppState, pal MonetPalette, mat MaterialMode, chat *store.OpenChat) {
	safe := ui.Current().SafeArea()
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Background(pal.ChatCanvas)).Children(func() {
		// Clean Orca-style 52px flat nav bar extending behind the top notch / status bar.
		ui.Column().Style(s.Width(s.Fill), s.Background(pal.ChatCanvas)).Children(func() {
			ui.Row().Style(
				s.Direction(s.Horizontal),
				s.Align(s.Center),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Of(
						s.MinHeight(52+in.Top),
						s.Padding(in.Top, 10+in.Right, 0, 6+in.Left),
					)
				}),
				s.Gap(6),
			).Children(func() {
				iconPillButton(pal, mat, iconBack, i18n.T("返回", "Back"), false, func() {
					a.CloseChat()
				})
				if chat.Avatar != "" || chat.CompanionID != "" {
					companionAvatar(pal, a.AvatarImageFor(chat.HostID, chat.Avatar), chat.Avatar, chat.CompanionID, chat.Title, "", 32, false)
				}
				ui.Column().Style(s.Grow(1), s.Gap(1)).Children(func() {
					title := chat.Title
					if chat.Kind == "topic" {
						title = "Topic · " + title
					}
					ui.Text(title).Style(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.MaxLines(1))
					sub := chat.HostName
					if chat.Paused {
						sub += " · " + i18n.T("已暂停自主", "Paused")
					}
					ui.Text(sub).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
				})
				iconPillButton(pal, mat, iconHash, i18n.T("话题", "Topics"), false, func() {
					a.TopicsSheetOpen.Set(true)
				})
				if chat.CompanionID != "" {
					iconPillButton(pal, mat, iconSparkle, i18n.T("轻触", "Emote"), false, func() {
						if a.HapticsEnabled.Peek() {
							mygo.Haptics.Medium()
						}
						go a.EmoteCompanion(chat.HostID, chat.CompanionID, "wave")
					})
					iconPillButton(pal, mat, iconInfo, i18n.T("详情", "Info"), false, func() {
						a.BotInfoSheetOpen.Set(true)
					})
				}
			})
			ui.Box().Style(s.Height(1), s.Width(s.Fill), s.Background(pal.Border))
		})

		// Editorial message stream + floating Liquid Glass composer overlaid cleanly at bottom.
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
				for _, m := range a.ChatMandates.Get() {
					if m.Status != "proposed" {
						continue
					}
					m := m
					ui.Column().Style(
						s.Padding(14), s.Gap(10), s.Radius(16),
						s.Background(pal.AnswerCardBg),
						s.BorderWidth(1), s.BorderColor(pal.AnswerCardBorder),
						cardEnterTransition(0),
					).Children(func() {
						ui.Text(i18n.T("待审批授权 · ", "Pending mandate · ") + m.Action).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.NeedsYou))
						if m.Summary != nil {
							ui.Text(*m.Summary).Style(s.FontSize(15), s.TextColor(pal.Text))
						}
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
							actionButton(pal, i18n.T("批准", "Approve"), iconCheck, true, false, func() {
								go func() { _ = a.DecideMandate(chat.HostID, m.CompanionID, m.ID, "approved", m.Revision) }()
							})
							actionButton(pal, i18n.T("拒绝", "Deny"), iconClose, false, true, func() {
								go func() { _ = a.DecideMandate(chat.HostID, m.CompanionID, m.ID, "denied", m.Revision) }()
							})
						})
					})
				}
				for _, r := range a.ChatRecruits.Get() {
					if r.Status != "proposed" || (chat.CompanionID != "" && r.ProposerID != chat.CompanionID) {
						continue
					}
					r := r
					ui.Column().Style(
						s.Padding(14), s.Gap(10), s.Radius(16),
						s.Background(pal.AnswerCardBg),
						s.BorderWidth(1), s.BorderColor(pal.AnswerCardBorder),
						cardEnterTransition(1),
					).Children(func() {
						ui.Text(i18n.T("提议招募新伙伴 · ", "Recruit proposal · ") + r.Name).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.AccentBlue))
						if r.Rationale != nil {
							ui.Text(*r.Rationale).Style(s.FontSize(15), s.TextColor(pal.Text))
						}
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
							actionButton(pal, i18n.T("批准", "Approve"), iconCheck, true, false, func() {
								go func() { _ = a.DecideRecruitment(chat.HostID, r.ID, "approved", r.Revision) }()
							})
							actionButton(pal, i18n.T("拒绝", "Deny"), iconClose, false, true, func() {
								go func() { _ = a.DecideRecruitment(chat.HostID, r.ID, "denied", r.Revision) }()
							})
						})
					})
				}

				msgs := a.ChatMessages.Get()
				if len(msgs) == 0 {
					ui.Text(i18n.T("还没有消息，发一句话唤醒伙伴吧。", "No messages yet — say hello to start.")).Style(s.FontSize(14), s.TextColor(pal.Muted))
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
					isUser := msg.AuthorKind == "user"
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
								ui.Text(msg.Body).Style(s.FontSize(msgFontSize), s.TextColor(userFg))
							})
						})
					} else {
						ui.Column().Style(
							s.Width(s.Fill),
							s.Gap(4),
							messageEnterTransition(false),
						).Key(msg.ID).Children(func() {
							ui.Text(msg.AuthorName).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.Muted))
							markdown.View(msg.Body, &markdown.Options{PreserveLineBreaks: true})
							if msg.TopicID != nil && *msg.TopicID != "" && chat.Kind != "topic" {
								tTitle := i18n.T("查看话题分支", "Open topic")
								if msg.TopicTitle != nil && *msg.TopicTitle != "" {
									tTitle = fmt.Sprintf("Topic · %s (%d)", *msg.TopicTitle, msg.ReplyCount)
								}
								ui.Row().Style(s.Direction(s.Horizontal), s.Padding(4, 0, 0, 0)).Children(func() {
									tagChip(pal, tTitle, false, func() {
										for _, tp := range a.ChatTopics.Peek() {
											if tp.ID == *msg.TopicID {
												a.OpenTopic(tp)
												return
											}
										}
										a.TopicsSheetOpen.Set(true)
									})
								})
							}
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
					draft := a.ChatDraft.Peek()
					if draft == "" {
						return
					}
					if a.HapticsEnabled.Peek() {
						mygo.Haptics.Light()
					}
					go func() { _ = a.SendChatMessage(draft) }()
				}
				ui.TextInput(a.ChatDraft).
					Placeholder(i18n.T("发消息给伙伴…", "Message companion…")).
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
