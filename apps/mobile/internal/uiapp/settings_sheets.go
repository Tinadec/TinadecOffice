package uiapp

import (
	"fmt"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/mobile"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/store"
)

func renderAllSheets(a *store.AppState) {
	// 1. Pair computer sheet: Account Discovery + 2-Step Fingerprint Verification + tinadec://pair URI.
	mobile.Sheet(a.PairSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.68, 0.92},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("配对电脑", "Pair computer"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			staged := a.PairConfirm.Get()
			ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
				ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
					if staged != nil {
						ui.Text(i18n.T("核对主机证书指纹", "Verify host fingerprint")).Style(s.FontSize(19), s.FontWeight(s.Bold), s.TextColor(pal.Text))
						ui.Text(i18n.T("请确认以下 SHA-256 指纹与桌面端「互联与设备」中显示的完全一致，避免局域网或中继中间人攻击。", "Confirm this SHA-256 fingerprint matches your desktop Peer Devices panel before completing mTLS pairing.")).Style(s.FontSize(12), s.TextColor(pal.Muted))
						ui.Column().Style(s.Padding(12), s.Gap(6), s.Background(pal.Raised), s.Radius(14)).Children(func() {
							if staged.Name != "" {
								ui.Text(staged.Name).Style(s.FontSize(15), s.FontWeight(s.Bold), s.TextColor(pal.Text))
							}
							if staged.Host != "" {
								ui.Text("LAN: " + staged.Address()).Style(s.FontSize(12), s.TextColor(pal.Muted))
							}
							if staged.Relay != "" {
								ui.Text("Relay: " + staged.Relay).Style(s.FontSize(12), s.TextColor(pal.Primary))
							}
							ui.Text(staged.Fingerprint).Style(s.FontSize(11), s.TextColor(pal.Text))
						})
						if errMsg := a.PairError.Get(); errMsg != "" {
							ui.Text(errMsg).Style(s.FontSize(12), s.TextColor(pal.Danger))
						}
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
							actionButton(pal, i18n.T("指纹一致，确认配对", "Confirm & pair"), iconCheck, true, false, func() {
								go func() { _ = a.ConfirmAndPair() }()
							})
							actionButton(pal, i18n.T("返回修改", "Back"), iconBack, false, false, func() {
								a.PairConfirm.Set(nil)
							})
						})
						return
					}

					ui.Text(i18n.T("配对 TinadecOffice 桌面端", "Pair TinadecOffice desktop")).Style(s.FontSize(19), s.FontWeight(s.Bold), s.TextColor(pal.Text))
					ui.Text(i18n.T("推荐登录同一 Lincube 账号自动发现电脑；也可直接粘贴桌面端复制的 tinadec://pair 配对链接（同时包含 LAN 与中继地址）。", "Sign in to Lincube to auto-discover computers, or paste a tinadec://pair link from desktop (supports both LAN and Relay fallback).")).Style(s.FontSize(12), s.TextColor(pal.Muted))
					ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
						actionButton(pal, i18n.T("用账号自动发现", "Account discovery"), iconUser, false, false, func() {
							a.PairSheetOpen.Set(false)
							a.OpenSettings("account")
						})
						actionButton(pal, i18n.T("本地演示主机", "Demo host"), iconPlay, false, false, func() {
							go func() {
								if err := a.StartDemoHost(); err == nil {
									a.Post(func() { a.PairSheetOpen.Set(false) })
								} else {
									a.Post(func() { a.PairError.Set(err.Error()) })
								}
							}()
						})
					})
					ui.TextInput(a.PairInput).
						Placeholder("tinadec://pair?host=192.168.1.10&port=48735&code=...&fp=...&relay=...").
						Style(
							s.Width(s.Fill), s.Padding(12), s.Background(pal.Raised),
							s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(12), s.TextColor(pal.Text),
						)
					if errMsg := a.PairError.Get(); errMsg != "" {
						ui.Text(errMsg).Style(s.FontSize(12), s.TextColor(pal.Danger))
					}
					actionButton(pal, i18n.T("解析并核对指纹", "Parse & verify fingerprint"), iconShield, true, false, func() {
						_ = a.PreparePairingInput(a.PairInput.Peek())
					})
				})
			})
		})
	})

	// 2. New companion sheet (Settings now uses the full multi-page animated overlay in settings_pages.go).
	mobile.Sheet(a.NewBotSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.48},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("新建伙伴", "New companion"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
				ui.Text(i18n.T("新建自主伙伴", "New autonomous companion")).Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(pal.Text))
				ui.TextInput(a.NewBotName).Placeholder(i18n.T("伙伴名称", "Name")).Style(
					s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(10), s.TextColor(pal.Text),
				)
				ui.TextInput(a.NewBotTag).Placeholder(i18n.T("一句话职责描述", "Short tagline")).Style(
					s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(10), s.TextColor(pal.Text),
				)
				actionButton(pal, i18n.T("创建伙伴", "Create companion"), iconPlus, true, false, func() {
					name := a.NewBotName.Peek()
					tag := a.NewBotTag.Peek()
					if name == "" {
						return
					}
					go func() { _ = a.CreateCompanion(name, tag) }()
				})
			})
		})
	})

	// 4. New group sheet.
	mobile.Sheet(a.NewGroupSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.58},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("新建群聊", "New group"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
				ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
					ui.Text(i18n.T("新建伙伴群聊", "New companion group")).Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(pal.Text))
					ui.TextInput(a.NewGroupName).Placeholder(i18n.T("群聊名称", "Group title")).Style(
						s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(10), s.TextColor(pal.Text),
					)
					snap := a.Snapshot.Get()
					ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
						for _, row := range snap.BotRows {
							if row.Kind != "bot" {
								continue
							}
							cid := row.CompanionID
							selected := a.NewGroupPick.Has(cid)
							tagChip(pal, row.Title, selected, func() {
								a.NewGroupPick.Toggle(cid)
							})
						}
					})
					actionButton(pal, i18n.T("创建群聊", "Create group"), iconUsers, true, false, func() {
						var ids []string
						for _, row := range a.Snapshot.Peek().BotRows {
							if row.Kind == "bot" && a.NewGroupPick.Has(row.CompanionID) {
								ids = append(ids, row.CompanionID)
							}
						}
						title := a.NewGroupName.Peek()
						go func() { _ = a.CreateGroup(title, ids) }()
					})
				})
			})
		})
	})

	// 5. Topics sheet inside companion chat.
	mobile.Sheet(a.TopicsSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.6, 0.9},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("话题分支", "Topics"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
				ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
					ui.Text(i18n.T("上下文隔离话题", "Context-isolated topics")).Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(pal.Text))
					for _, tp := range a.ChatTopics.Get() {
						tp := tp
						title := i18n.T("未命名话题", "Untitled topic")
						if tp.Title != nil && *tp.Title != "" {
							title = *tp.Title
						}
						mobile.ListRow(mobile.RowOptions{
							Title:      title,
							Subtitle:   fmt.Sprintf("%d msgs", tp.MessageCount),
							Disclosure: true,
						}).OnClick(func() { a.OpenTopic(tp) }).Focusable()
					}
					ui.TextInput(a.TopicTitle).Placeholder(i18n.T("新话题标题", "New topic title")).Style(
						s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Radius(10), s.TextColor(pal.Text),
					)
					ui.TextInput(a.TopicBody).Placeholder(i18n.T("首条消息（可选）", "Opening message (optional)")).Style(
						s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Radius(10), s.TextColor(pal.Text),
					)
					actionButton(pal, i18n.T("开启新话题", "Start topic"), iconHash, true, false, func() {
						t := a.TopicTitle.Peek()
						b := a.TopicBody.Peek()
						go func() { _ = a.StartNewTopic(t, b) }()
					})
				})
			})
		})
	})

	// 6. Companion info sheet.
	mobile.Sheet(a.BotInfoSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.65, 0.92},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("伙伴详情", "Companion details"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			chat := a.Chat.Get()
			if chat == nil {
				return
			}
			ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
				ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
					ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(10)).Children(func() {
						companionAvatar(pal, a.AvatarImageFor(chat.HostID, chat.Avatar), chat.Avatar, chat.CompanionID, chat.Title, "running", 44, false)
						ui.Column().Style(s.Grow(1)).Children(func() {
							ui.Text(chat.Title).Style(s.FontSize(18), s.FontWeight(s.Bold), s.TextColor(pal.Text))
							ui.Text(chat.HostName).Style(s.FontSize(12), s.TextColor(pal.Muted))
						})
						lbl := i18n.T("暂停自主", "Pause")
						if chat.Paused {
							lbl = i18n.T("恢复自主", "Resume")
						}
						actionButton(pal, lbl, nil, false, !chat.Paused, func() {
							mygo.Haptics.Light()
							go a.ToggleChatPause()
						})
					})

					if mems := a.ChatMemories.Get(); len(mems) > 0 {
						ui.Text(i18n.T("私有记忆", "Memories")).Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(pal.Muted))
						for _, m := range mems {
							ui.Box().Style(s.Padding(10), s.Background(pal.Raised), s.Radius(10)).Children(func() {
								ui.Text(m.Content).Style(s.FontSize(13), s.TextColor(pal.Text))
							})
						}
					}
					if skills := a.ChatSkills.Get(); len(skills) > 0 {
						ui.Text(i18n.T("已绑定技能", "Skills")).Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(pal.Muted))
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(6), s.Wrap(true)).Children(func() {
							for _, sk := range skills {
								tagChip(pal, sk.Name, sk.Enabled, func() {})
							}
						})
					}
					if plans := a.ChatPlans.Get(); len(plans) > 0 {
						ui.Text(i18n.T("计划", "Plans")).Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(pal.Muted))
						for _, pl := range plans {
							ui.Column().Style(s.Padding(10), s.Gap(2), s.Background(pal.Raised), s.Radius(10)).Children(func() {
								ui.Text(pl.Title).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
								if pl.Summary != nil {
									ui.Text(*pl.Summary).Style(s.FontSize(12), s.TextColor(pal.Muted))
								}
							})
						}
					}
					if todos := a.ChatTodos.Get(); len(todos) > 0 {
						ui.Text(i18n.T("待办", "Todos")).Style(s.FontSize(13), s.FontWeight(s.Bold), s.TextColor(pal.Muted))
						for _, td := range todos {
							mark := "○ "
							if td.Status == "done" {
								mark = "● "
							}
							ui.Text(mark + td.Title).Style(s.FontSize(13), s.TextColor(pal.Text))
						}
					}
				})
			})
		})
	})

	// 7. New workspace Agent session sheet.
	mobile.Sheet(a.NewSessionSheetOpen, mobile.SheetOptions{
		Detents:    []float32{0.60, 0.85},
		Background: currentPalette(a).CardSolid,
		Label:      i18n.T("新建会话", "New session"),
	}, func() {
		ui.Dynamic(func() {
			pal := currentPalette(a)
			snap := a.Snapshot.Get()
			pickedProj := a.NewSessionProject.Get()
			ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
				ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
					ui.Text(i18n.T("新建工作区会话", "New workspace session")).Style(s.FontSize(18), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
					ui.TextInput(a.NewSessionTitle).Placeholder(i18n.T("会话标题（可选）", "Session title (optional)")).Style(
						s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(12), s.FontSize(15), s.TextColor(pal.Text),
					)
					// Let user pick from synced desktop projects.
					var projects []struct{ ID, Name string }
					for _, h := range snap.Hosts {
						if st := snap.HostStates[h.ID]; st != nil {
							for _, p := range st.Projects {
								projects = append(projects, struct{ ID, Name string }{p.ID, p.Name})
							}
						}
					}
					if len(projects) > 0 {
						ui.Text(i18n.T("选择项目文件夹", "Project folder")).Style(s.FontSize(13), s.TextColor(pal.Muted))
						ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
							for idx, p := range projects {
								p := p
								selected := pickedProj == p.ID || (pickedProj == "" && idx == 0)
								tagChip(pal, p.Name, selected, func() {
									a.NewSessionProject.Set(p.ID)
								})
							}
						})
					}
					ui.TextInput(a.NewSessionPrompt).Placeholder(i18n.T("首条指令（可选，创建后直接发送）", "Opening prompt (optional)")).Style(
						s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Focused(s.BorderColor(pal.BorderHighlight)), s.Radius(12), s.FontSize(15), s.TextColor(pal.Text),
					)
					actionButton(pal, i18n.T("创建并进入会话", "Create & open session"), iconPlus, true, false, func() {
						pid := a.NewSessionProject.Peek()
						title := a.NewSessionTitle.Peek()
						prompt := a.NewSessionPrompt.Peek()
						go func() { _ = a.CreateWorkspaceSession(pid, title, prompt) }()
					})
				})
			})
		})
	})
}
