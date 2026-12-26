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
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		// Clean TinadecOffice top bar with synced companion avatar.
		header := ui.Row().Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Margin(10, 12, 0, 12),
			s.Padding(8, 10),
			s.Gap(10),
			s.Radius(12),
			cardEnterTransition(0),
		)
		applyChromeMaterial(header, pal, mat, pal.GlassTint, false)
		header.Children(func() {
			iconPillButton(pal, mat, iconBack, i18n.T("返回", "Back"), false, func() {
				a.CloseChat()
			})
			if chat.Avatar != "" || chat.CompanionID != "" {
				avatarBadgeWithImage(pal, a.AvatarImageFor(chat.HostID, chat.Avatar), chat.Title, "", 32, false)
			}
			ui.Column().Style(s.Grow(1), s.Gap(1)).Children(func() {
				title := chat.Title
				if chat.Kind == "topic" {
					title = "Topic · " + title
				}
				ui.Text(title).Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(pal.Text), s.MaxLines(1))
				sub := chat.HostName
				if chat.Paused {
					sub += " · " + i18n.T("已暂停自主", "Paused")
				}
				ui.Text(sub).Style(s.FontSize(11), s.TextColor(pal.Muted), s.MaxLines(1))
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

		// Message stream + inline approval cards.
		ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
			ui.Column().Style(s.Width(s.Fill), s.Padding(14), s.Gap(12)).Children(func() {
				for _, m := range a.ChatMandates.Get() {
					if m.Status != "proposed" {
						continue
					}
					m := m
					ui.Column().Style(
						s.Padding(12), s.Gap(8), s.Radius(16),
						s.Background(s.RGBA(pal.Warning.R, pal.Warning.G, pal.Warning.B, 0.14)),
						s.BorderWidth(1), s.BorderColor(pal.Warning),
						cardEnterTransition(0),
					).Children(func() {
						ui.Text(i18n.T("待审批授权：", "Pending mandate: ") + m.Action).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(pal.Warning))
						if m.Summary != nil {
							ui.Text(*m.Summary).Style(s.FontSize(13), s.TextColor(pal.Text))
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
						s.Padding(12), s.Gap(8), s.Radius(16),
						s.Background(pal.PrimarySoft),
						s.BorderWidth(1), s.BorderColor(pal.PrimaryBorder),
						cardEnterTransition(1),
					).Children(func() {
						ui.Text(i18n.T("提议招募新伙伴：", "Recruit proposal: ") + r.Name).Style(s.FontSize(12), s.FontWeight(s.Bold), s.TextColor(pal.Primary))
						if r.Rationale != nil {
							ui.Text(*r.Rationale).Style(s.FontSize(13), s.TextColor(pal.Text))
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
					ui.Text(i18n.T("还没有消息，发一句话唤醒伙伴吧。", "No messages yet — say hello to start.")).Style(s.FontSize(13), s.TextColor(pal.Muted))
					return
				}
				for _, msg := range msgs {
					msg := msg
					isUser := msg.AuthorKind == "user"
					align := s.Start
					bg := pal.BotBubble
					if isUser {
						align = s.End
						bg = pal.UserBubble
					}
					ui.Column().Style(
						s.Width(s.Fill),
						s.Align(align),
						s.Gap(3),
						messageEnterTransition(isUser),
					).Key(msg.ID).Children(func() {
						if !isUser {
							ui.Text(msg.AuthorName).Style(s.FontSize(11), s.FontWeight(s.Semibold), s.TextColor(pal.Muted))
						}
						bubble := ui.Column().Style(
							s.MaxWidth(330),
							s.Padding(10, 13),
							s.Radius(12),
							s.Background(bg),
							s.Gap(6),
						)
						if !isUser {
							bubble.Style(s.BorderWidth(1), s.BorderColor(pal.Border))
						}
						msgFontSize := float32(a.ChatFontSize.Get())
						if msgFontSize < 12 {
							msgFontSize = 14
						}
						userFg := pal.Text
						if !pal.Dark || pal.PresetID != "neutral" {
							userFg = pal.OnPrimary
						}
						bubble.Children(func() {
							if isUser {
								ui.Text(msg.Body).Style(s.FontSize(msgFontSize), s.TextColor(userFg))
							} else {
								markdown.View(msg.Body, &markdown.Options{PreserveLineBreaks: true})
							}
							if msg.TopicID != nil && *msg.TopicID != "" && chat.Kind != "topic" {
								tTitle := i18n.T("查看话题分支", "Open topic")
								if msg.TopicTitle != nil && *msg.TopicTitle != "" {
									tTitle = fmt.Sprintf("Topic · %s (%d)", *msg.TopicTitle, msg.ReplyCount)
								}
								tagChip(pal, tTitle, true, func() {
									for _, tp := range a.ChatTopics.Peek() {
										if tp.ID == *msg.TopicID {
											a.OpenTopic(tp)
											return
										}
									}
									a.TopicsSheetOpen.Set(true)
								})
							}
						})
					})
				}
			})
		})

		// Floating glass composer bar.
		composer := ui.Row().Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Margin(0, 12, 14, 12),
			s.Padding(6, 8, 6, 12),
			s.Gap(8),
			s.Radius(28),
		)
		applyChromeMaterial(composer, pal, mat, pal.GlassTint, true)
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
					s.Padding(8, 6),
					s.Background(s.Transparent),
					s.BorderWidth(0),
					s.TextColor(pal.Text),
				)
			iconPillButton(pal, mat, iconSend, i18n.T("发送", "Send"), true, send)
		})
	})
}
