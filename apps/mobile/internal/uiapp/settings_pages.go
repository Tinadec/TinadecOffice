package uiapp

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/tinadec/office-mobile/internal/auth"
	"github.com/tinadec/office-mobile/internal/i18n"
	"github.com/tinadec/office-mobile/internal/peer"
	"github.com/tinadec/office-mobile/internal/store"
)

// renderSettingsOverlay renders the full-screen multi-page Settings experience modeled on
// Orca's grouped settings navigation while powered by Tinadec's Lincube Account, Denv P2P
// connectivity ladder, Official/Custom Relay fallback, OKLCH Monet, and Liquid Glass.
func renderSettingsOverlay(a *store.AppState, pal MonetPalette, mat MaterialMode, page string) {
	safe := ui.Current().SafeArea()
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Background(pal.Canvas)).Children(func() {
		// Clean Orca 52px top nav bar extending behind the top notch / status bar.
		ui.Column().Style(s.Width(s.Fill), s.Background(pal.Canvas)).Children(func() {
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
					if a.HapticsEnabled.Peek() {
						mygo.Haptics.Light()
					}
					if page == "root" {
						a.CloseSettings()
					} else {
						a.OpenSettings("root")
					}
				})
				ui.Text(settingsPageTitle(page)).Style(
					s.FontSize(17),
					s.FontWeight(s.Semibold),
					s.TextColor(pal.Text),
					s.Grow(1),
					s.MaxLines(1),
				)
			})
			ui.Box().Style(s.Height(1), s.Width(s.Fill), s.Background(pal.Border))
		})

		ui.ScrollView().Style(s.Width(s.Fill), s.Grow(1)).Children(func() {
			ui.Column().Style(
				s.Width(s.Fill),
				s.Dynamic(func() s.Attr {
					in := safe.Get()
					return s.Padding(12, in.Right, 44+in.Bottom, in.Left)
				}),
			).Children(func() {
				switch page {
				case "account":
					renderSettingsAccountPage(a, pal, mat)
				case "network":
					renderSettingsNetworkPage(a, pal, mat)
				case "appearance":
					renderSettingsAppearancePage(a, pal, mat)
				case "notifications":
					renderSettingsNotificationsPage(a, pal, mat)
				case "chat":
					renderSettingsChatPage(a, pal, mat)
				case "security":
					renderSettingsSecurityPage(a, pal, mat)
				case "diagnostics":
					renderSettingsDiagnosticsPage(a, pal, mat)
				case "about":
					renderSettingsAboutPage(a, pal, mat)
				default:
					renderSettingsRootMenu(a, pal, mat)
				}
			})
		})
	})
}

func settingsPageTitle(page string) string {
	switch page {
	case "account":
		return i18n.T("账号与节点发现", "Account & Discovery")
	case "network":
		return i18n.T("公网 P2P 与中继", "Network & Relay")
	case "appearance":
		return i18n.T("外观与莫奈取色", "Appearance")
	case "notifications":
		return i18n.T("通知设置", "Notifications")
	case "chat":
		return i18n.T("聊天偏好", "Chat")
	case "security":
		return i18n.T("设备与安全", "Devices & Security")
	case "diagnostics":
		return i18n.T("故障排查与日志", "Troubleshooting")
	case "about":
		return i18n.T("关于 TinadecOffice", "About")
	default:
		return i18n.T("设置", "Settings")
	}
}

func renderSettingsMenuRow(pal MonetPalette, svg *ui.SVG, title, value string, onClick func()) {
	ui.Row().
		Style(
			s.Direction(s.Horizontal),
			s.Align(s.Center),
			s.Padding(14, 16),
			s.Gap(14),
			s.Width(s.Fill),
			s.Cursor(s.CursorPointer),
			rowPressTransition(pal),
		).
		Role(ui.RoleButton).
		Label(title).
		Focusable().
		OnClick(func() {
			mygo.Haptics.Light()
			onClick()
		}).
		Children(func() {
			ui.Icon(svg).Style(s.Width(18), s.Height(18), s.TextColor(pal.Muted), s.NoShrink(true))
			ui.Text(title).Style(
				s.FontSize(16),
				s.FontWeight(s.Weight(400)),
				s.TextColor(pal.Text),
				s.Grow(1),
				s.MaxLines(1),
			)
			if value != "" {
				ui.Text(value).Style(s.FontSize(14), s.TextColor(pal.Subtle), s.MaxLines(1))
			}
			ui.Icon(iconChevronRight).Style(s.Width(15), s.Height(15), s.TextColor(pal.Subtle), s.NoShrink(true))
		})
}

func renderSettingsRootMenu(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	acc := a.Account.Get()
	nodes := a.AccountNodes.Get()
	snap := a.Snapshot.Get()

	// Account Hero Row (Orca Settings top group).
	cardGroup(pal, mat, 0, func() {
		ui.Row().
			Style(
				s.Direction(s.Horizontal), s.Align(s.Center),
				s.Padding(14, 16), s.Gap(12), s.Cursor(s.CursorPointer),
				rowPressTransition(pal),
			).
			Role(ui.RoleButton).
			Label(i18n.T("Lincube 账号", "Lincube Account")).
			Focusable().
			OnClick(func() { a.OpenSettings("account") }).
			Children(func() {
				if acc != nil {
					avatarBadge(pal, acc.Nickname, "", 42, false)
					ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
						ui.Text(acc.Nickname).Style(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
						sub := acc.Email
						if sub == "" {
							sub = acc.Subject
						}
						ui.Text(fmt.Sprintf("%s · %d %s", sub, len(nodes), i18n.T("台设备", "nodes"))).Style(s.FontSize(13), s.TextColor(pal.Muted))
					})
				} else {
					ui.Box().Style(s.Width(42), s.Height(42), s.Radius(21), s.Background(pal.Raised), s.Align(s.Center), s.Justify(s.Center)).Children(func() {
						ui.Icon(iconUser).Style(s.Width(20), s.Height(20), s.TextColor(pal.Muted))
					})
					ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
						ui.Text(i18n.T("登录 Lincube 账号", "Sign in to Lincube")).Style(s.FontSize(16), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
						ui.Text(i18n.T("发现账号下电脑并启用公网互联", "Discover computers & relay access")).Style(s.FontSize(13), s.TextColor(pal.Muted))
					})
				}
				ui.Icon(iconChevronRight).Style(s.Width(15), s.Height(15), s.TextColor(pal.Subtle))
			})
	})

	// Group 1: Network & Security.
	quietSectionHeading(pal, i18n.T("互联与设备", "Connectivity"), 0)
	relaySummary := i18n.T("仅 P2P", "P2P only")
	if a.RelayEnabled.Get() {
		if a.RelayMode.Get() == "custom" {
			relaySummary = i18n.T("自定义中继", "Custom Relay")
		} else {
			relaySummary = i18n.T("官方中继", "Official Relay")
		}
	}
	cardGroup(pal, mat, 1, func() {
		renderSettingsMenuRow(pal, iconCloud, i18n.T("公网 P2P 与中继", "Network & Relay"), relaySummary, func() {
			a.OpenSettings("network")
		})
		insetDivider(pal, 48)
		renderSettingsMenuRow(pal, iconShield, i18n.T("设备与安全", "Devices & Security"), fmt.Sprintf("%d/%d", snap.ConnectedHosts, len(snap.Hosts)), func() {
			a.OpenSettings("security")
		})
	})

	// Group 2: Appearance, Notifications, Chat (Orca grouped menu rhythm).
	quietSectionHeading(pal, i18n.T("外观与交互", "Preferences"), 0)
	themeLabel := i18n.T("浅色", "Light")
	if pal.Dark {
		themeLabel = i18n.T("深色", "Dark")
	}
	cardGroup(pal, mat, 2, func() {
		renderSettingsMenuRow(pal, iconPalette, i18n.T("外观与壁纸", "Appearance"), themeLabel, func() {
			a.OpenSettings("appearance")
		})
		insetDivider(pal, 48)
		renderSettingsMenuRow(pal, iconBell, i18n.T("通知", "Notifications"), "", func() {
			a.OpenSettings("notifications")
		})
		insetDivider(pal, 48)
		renderSettingsMenuRow(pal, iconMessage, i18n.T("聊天", "Chat"), fmt.Sprintf("%dpt", a.ChatFontSize.Get()), func() {
			a.OpenSettings("chat")
		})
	})

	// Group 3: Diagnostics & About.
	quietSectionHeading(pal, i18n.T("诊断与关于", "Diagnostics"), 0)
	cardGroup(pal, mat, 3, func() {
		renderSettingsMenuRow(pal, iconWrench, i18n.T("故障排查与日志", "Troubleshooting"), fmt.Sprintf("%d", len(a.ConnLogs.Get())), func() {
			a.OpenSettings("diagnostics")
		})
		insetDivider(pal, 48)
		renderSettingsMenuRow(pal, iconInfo, i18n.T("关于 TinadecOffice", "About"), appVersionLabel(), func() {
			a.OpenSettings("about")
		})
	})
}

func renderSettingsAccountPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	acc := a.Account.Get()
	nodes := a.AccountNodes.Get()

	if acc == nil {
		cardGroup(pal, mat, 0, func() {
			ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
				ui.Text(i18n.T("登录 Lincube / Logto 账号", "Sign in with Lincube / Logto")).Style(s.FontSize(17), s.FontWeight(s.Bold), s.TextColor(pal.Text))
				ui.Text(i18n.T("使用系统浏览器完成 OIDC 登录并回调 tinadec://auth/callback；令牌加密保存在系统钥匙串中，不登录时依然可纯局域网扫码配对。", "Signs in via system browser OIDC back to tinadec://auth/callback. Credentials stay encrypted in OS keychain; LAN pairing still works without signing in.")).Style(s.FontSize(12), s.TextColor(pal.Muted))
				ui.TextInput(a.AccountServer).
					Placeholder(auth.DefaultOfficialAuthURL).
					Style(s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Radius(12), s.TextColor(pal.Text))
				ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
					actionButton(pal, i18n.T("打开浏览器登录", "Sign in via browser"), iconUser, true, false, func() {
						urlStr, err := auth.BuildAuthorizeURL(a.AccountServer.Peek(), a.DeviceID)
						if err != nil {
							a.Toast.Set(err.Error())
							return
						}
						_ = mygo.Shell.OpenExternal(urlStr)
						a.Toast.Set(i18n.T("已在系统浏览器打开登录页…", "Opened OIDC sign-in in browser…"))
					})
					actionButton(pal, i18n.T("体验演示账号", "Demo account"), iconSparkle, false, false, func() {
						go func() { _ = a.StartDemoHost() }()
					})
				})
			})
		})
		return
	}

	cardGroup(pal, mat, 0, func() {
		ui.Column().Style(s.Padding(16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(12)).Children(func() {
				avatarBadge(pal, acc.Nickname, "running", 48, false)
				ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
					ui.Text(acc.Nickname).Style(s.FontSize(17), s.FontWeight(s.Bold), s.TextColor(pal.Text))
					if acc.Email != "" {
						ui.Text(acc.Email).Style(s.FontSize(12), s.TextColor(pal.Muted))
					}
					ui.Text(acc.ServerURL).Style(s.FontSize(11), s.TextColor(pal.Subtle))
				})
			})
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8)).Children(func() {
				actionButton(pal, i18n.T("退出账号", "Sign out"), iconLogOut, false, true, func() {
					a.SignOutAccount()
				})
			})
		})
	})

	quietSectionHeading(pal, i18n.T("账号下发现的电脑 (Denv)", "Account computers (Denv)"), len(nodes))
	if len(nodes) == 0 {
		emptyState(pal, mat, iconCloud, i18n.T("暂未发现绑定电脑", "No account computers yet"), i18n.T("在桌面端登录同一 Lincube 账号并启用 Denv 桥接后会自动出现在这里。", "Sign in with the same Lincube account on desktop with Denv bridge enabled."), "", nil)
		return
	}
	pol := a.RelayPolicySnapshot()
	cardGroup(pal, mat, 1, func() {
		for i, n := range nodes {
			if i > 0 {
				rowDivider(pal)
			}
			n := n
			ranked := peer.RankCandidates(n.Candidates, pol)
			bestLabel := i18n.T("离线", "Offline")
			if len(ranked) > 0 {
				bestLabel = fmt.Sprintf("%s (%dms)", peer.RouteLabel(ranked[0].Kind, i18n.Current() == i18n.ZhCN), ranked[0].RTTMs)
			}
			ui.Column().Style(s.Padding(14), s.Gap(8)).Children(func() {
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(10)).Children(func() {
					ui.Box().Style(s.Width(36), s.Height(36), s.Radius(12), s.Background(pal.Raised), s.Align(s.Center), s.Justify(s.Center)).Children(func() {
						ui.Icon(iconMonitor).Style(s.Width(18), s.Height(18), s.TextColor(pal.Text))
					})
					ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
						ui.Text(n.DisplayName).Style(s.FontSize(15), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
						ui.Text(n.SpaceName + " · " + bestLabel).Style(s.FontSize(12), s.TextColor(pal.Muted))
					})
				})
				ui.Row().Style(s.Direction(s.Horizontal), s.Gap(6), s.Wrap(true)).Children(func() {
					for _, cand := range ranked {
						tagChip(pal, fmt.Sprintf("%s %dms", peer.RouteLabel(cand.Kind, i18n.Current() == i18n.ZhCN), cand.RTTMs), cand.Kind == ranked[0].Kind, func() {})
					}
				})
			})
		}
	})
}

func renderSettingsNetworkPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	quietSectionHeading(pal, i18n.T("Denv 三层连通策略", "Denv 3-Tier Connectivity"), 0)
	cardGroup(pal, mat, 0, func() {
		ui.Column().Style(s.Padding(14, 16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(10)).Children(func() {
				ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
					ui.Text(i18n.T("优先 P2P 直连", "Prefer direct P2P")).Style(s.FontSize(15), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text))
					ui.Text(i18n.T("L1 局域网 / STUN ICE 打洞 → L2 Tailscale / 隧道，能直连绝不绕行", "L1 LAN / ICE hole-punching → L2 Tailscale / Tunnel before falling back")).Style(s.FontSize(12), s.TextColor(pal.Muted))
				})
				orcaSwitch(pal, a.PreferP2P, i18n.T("优先 P2P 直连", "Prefer direct P2P"))
			})
			ui.Box().Style(s.Height(1), s.Background(pal.Border))
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(10)).Children(func() {
				ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
					ui.Text(i18n.T("启用 L3 端到端加密中继", "Enable L3 E2EE Relay fallback")).Style(s.FontSize(15), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text))
					ui.Text(i18n.T("对称 NAT 或严格防火墙无法 P2P 时自动回落盲转；中继仅转发 TLS 1.3 密文", "Zero-trust blind forwarding when strict NAT blocks P2P; relay only sees TLS 1.3 ciphertext")).Style(s.FontSize(12), s.TextColor(pal.Muted))
				})
				orcaSwitch(pal, a.RelayEnabled, i18n.T("启用中继回落", "Enable relay fallback"))
			})
		})
	})

	if a.RelayEnabled.Get() {
		quietSectionHeading(pal, i18n.T("中继提供方", "Relay provider"), 0)
		mode := a.RelayMode.Get()
		cardGroup(pal, mat, 1, func() {
			ui.Column().Style(s.Padding(14), s.Gap(12)).Children(func() {
				ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
					tagChip(pal, i18n.T("官方中继 (Tinadec)", "Official Relay"), mode == "official", func() {
						a.RelayMode.Set("official")
						a.SaveCurrentRelayPolicy()
					})
					tagChip(pal, i18n.T("自定义中继服务器", "Custom Relay"), mode == "custom", func() {
						a.RelayMode.Set("custom")
						a.SaveCurrentRelayPolicy()
					})
				})
				if mode == "official" {
					ui.Column().Style(s.Padding(10, 12), s.Gap(3), s.Background(pal.Raised), s.Radius(12)).Children(func() {
						ui.Text(i18n.T("官方盲转中继端点", "Official blind-relay endpoint")).Style(s.FontSize(11), s.TextColor(pal.Muted))
						ui.Text(a.OfficialRelayURL.Get()).Style(s.FontSize(13), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
					})
				} else {
					ui.TextInput(a.CustomRelayURL).
						Placeholder("relay+https://relay.your-domain.com").
						Style(s.Width(s.Fill), s.Padding(10, 12), s.Background(pal.Raised), s.BorderWidth(1), s.BorderColor(pal.Border), s.Radius(12), s.TextColor(pal.Text))
				}
				actionButton(pal, i18n.T("保存互联与中继策略", "Save network policy"), iconCheck, true, false, func() {
					a.SaveCurrentRelayPolicy()
					a.Toast.Set(i18n.T("已保存 P2P 与中继策略", "Saved P2P & relay policy"))
				})
			})
		})
	}
}

func renderSettingsAppearancePage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	curSeed := a.MonetSeed.Get()
	wallPath := a.WallpaperPath.Get()
	wallDim := a.WallpaperDim.Get()

	quietSectionHeadingWithAction(pal, i18n.T("色彩风格 (Office / 莫奈)", "Color Style (Office / Monet)"), 0, fmt.Sprintf("#%02X%02X%02X", pal.Seed.R, pal.Seed.G, pal.Seed.B), nil)
	cardGroup(pal, mat, 0, func() {
		ui.Row().Style(s.Direction(s.Horizontal), s.Padding(12), s.Gap(8), s.Wrap(true)).Children(func() {
			for _, preset := range MonetPresets {
				preset := preset
				selected := curSeed == preset.ID
				swatch := ResolvePresetSeed(preset.ID, a.SystemAccent.Get())
				swatchBg := s.RGB(swatch.R, swatch.G, swatch.B)
				if preset.ID == "neutral" && pal.Dark {
					swatchBg = s.Hex("#E4E4E7")
				}
				bd := pal.Border
				if selected {
					bd = pal.Primary
				}
				ui.Row().Style(
					s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6),
					s.Padding(6, 10), s.Radius(10),
					s.Background(func() s.Color {
						if selected {
							return pal.PrimarySoft
						}
						return pal.Raised
					}()),
					s.BorderWidth(1), s.BorderColor(bd),
					s.Cursor(s.CursorPointer),
					interactiveSurface(1.03, 0.96),
				).Role(ui.RoleButton).Label(preset.Label).Focusable().OnClick(func() {
					if a.HapticsEnabled.Peek() {
						mygo.Haptics.Light()
					}
					a.MonetSeed.Set(preset.ID)
				}).Children(func() {
					ui.Box().Style(s.Width(11), s.Height(11), s.Radius(6), s.Background(swatchBg), s.BorderWidth(1), s.BorderColor(pal.Border))
					ui.Text(preset.Label).Style(s.FontSize(12), s.FontWeight(s.Weight(500)), s.TextColor(pal.Text))
				})
			}
		})
	})

	quietSectionHeading(pal, i18n.T("背景壁纸 (默认纯色)", "Background Wallpaper"), 0)
	cardGroup(pal, mat, 1, func() {
		ui.Column().Style(s.Padding(14), s.Gap(10)).Children(func() {
			statusText := i18n.T("当前：简洁纯色背景（与 TinadecOffice 桌面端一致）", "Current: Clean solid canvas (matches TinadecOffice desktop)")
			if wallPath != "" {
				statusText = i18n.T("当前壁纸：", "Active wallpaper: ") + filepath.Base(wallPath)
			}
			ui.Text(statusText).Style(s.FontSize(13), s.TextColor(pal.Text), s.MaxLines(1))
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
				actionButton(pal, i18n.T("选择壁纸图片", "Choose wallpaper"), iconPalette, true, false, func() {
					go func() {
						paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
							Title: i18n.T("选择背景壁纸", "Choose background wallpaper"),
							Filters: []mygo.FileFilter{
								{Name: "Images", Extensions: []string{"png", "jpg", "jpeg", "webp"}, MIMETypes: []string{"image/*"}},
							},
						})
						if err != nil || len(paths) == 0 {
							return
						}
						if serr := a.SetWallpaperFile(paths[0]); serr != nil {
							a.Post(func() { a.Toast.Set(i18n.T("无法加载壁纸：", "Failed to load wallpaper: ") + serr.Error()) })
						} else {
							a.Post(func() { a.Toast.Set(i18n.T("已应用自定义壁纸", "Custom wallpaper applied")) })
						}
					}()
				})
				if wallPath != "" {
					actionButton(pal, i18n.T("恢复纯色背景", "Reset to solid"), iconTrash, false, false, func() {
						a.ClearWallpaper()
						a.Toast.Set(i18n.T("已恢复简洁纯色背景", "Reset to clean solid background"))
					})
				}
			})
			if wallPath != "" {
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
					ui.Text(i18n.T("壁纸遮罩", "Wallpaper dim")).Style(s.FontSize(13), s.TextColor(pal.Muted), s.Grow(1))
					tagChip(pal, i18n.T("柔和", "Light"), wallDim <= 0.45, func() { a.SetWallpaperDim(0.38) })
					tagChip(pal, i18n.T("适中", "Medium"), wallDim > 0.45 && wallDim <= 0.66, func() { a.SetWallpaperDim(0.58) })
					tagChip(pal, i18n.T("深邃", "Deep"), wallDim > 0.66, func() { a.SetWallpaperDim(0.76) })
				})
			}
		})
	})

	quietSectionHeading(pal, i18n.T("悬浮栏材质与深浅色", "Chrome Material & Theme"), 0)
	cardGroup(pal, mat, 2, func() {
		ui.Column().Style(s.Padding(14, 16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Gap(8), s.Wrap(true)).Children(func() {
				tagChip(pal, i18n.T("液态玻璃", "Liquid Glass"), mat == MaterialLiquidGlass, func() { a.MaterialMode.Set(string(MaterialLiquidGlass)) })
				tagChip(pal, i18n.T("亚克力磨砂", "Acrylic"), mat == MaterialAcrylic, func() { a.MaterialMode.Set(string(MaterialAcrylic)) })
				tagChip(pal, i18n.T("纯色", "Solid"), mat == MaterialSolid, func() { a.MaterialMode.Set(string(MaterialSolid)) })
			})
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("深色外观", "Dark mode")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.DarkTheme, i18n.T("深色外观", "Dark mode"))
			})
		})
	})

	quietSectionHeading(pal, i18n.T("用量显示与语言", "Usage & Language"), 0)
	cardGroup(pal, mat, 3, func() {
		ui.Column().Style(s.Padding(14), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
				ui.Text(i18n.T("配额条口径", "Usage bars")).Style(s.FontSize(14), s.TextColor(pal.Text), s.Grow(1))
				tagChip(pal, i18n.T("已用", "Used"), a.UsageDisplay.Get() == "used", func() { a.UsageDisplay.Set("used") })
				tagChip(pal, i18n.T("剩余", "Remaining"), a.UsageDisplay.Get() == "remaining", func() { a.UsageDisplay.Set("remaining") })
			})
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
				ui.Text(i18n.T("界面语言", "Language")).Style(s.FontSize(14), s.TextColor(pal.Text), s.Grow(1))
				tagChip(pal, "中文", a.Locale.Get() == string(i18n.ZhCN), func() {
					i18n.SetLocale(i18n.ZhCN)
					a.Locale.Set(string(i18n.ZhCN))
				})
				tagChip(pal, "EN", a.Locale.Get() == string(i18n.En), func() {
					i18n.SetLocale(i18n.En)
					a.Locale.Set(string(i18n.En))
				})
			})
		})
	})
}

func renderSettingsNotificationsPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	quietSectionHeading(pal, i18n.T("提醒分类", "Alert categories"), 0)
	cardGroup(pal, mat, 0, func() {
		ui.Column().Style(s.Padding(14, 16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("伙伴授权与招募审批", "Companion mandates & recruitments")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.NotifyCompanionApproval, i18n.T("伙伴审批通知", "Companion approvals"))
			})
			ui.Box().Style(s.Height(1), s.Background(pal.Border))
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("伙伴主动消息与日程汇总", "Proactive companion messages")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.NotifyCompanionMessage, i18n.T("伙伴消息通知", "Companion messages"))
			})
			ui.Box().Style(s.Height(1), s.Background(pal.Border))
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("工作区 Agent 待审批提醒", "Workspace agent approvals")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.NotifyAgentApproval, i18n.T("Agent 审批通知", "Agent approvals"))
			})
		})
	})
}

func renderSettingsChatPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	size := a.ChatFontSize.Get()
	quietSectionHeading(pal, i18n.T("文字与手感", "Text & Haptics"), 0)
	cardGroup(pal, mat, 0, func() {
		ui.Column().Style(s.Padding(14, 16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(8)).Children(func() {
				ui.Text(i18n.T("消息字号", "Message size")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				tagChip(pal, i18n.T("小", "S"), size == 13, func() { a.ChatFontSize.Set(13) })
				tagChip(pal, i18n.T("标准", "M"), size == 14, func() { a.ChatFontSize.Set(14) })
				tagChip(pal, i18n.T("大", "L"), size == 16, func() { a.ChatFontSize.Set(16) })
			})
			ui.Box().Style(s.Padding(12), s.Radius(14), s.Background(pal.Raised)).Children(func() {
				ui.Text(i18n.T("预览：Tina 正在通过 P2P 直连同步你的上下文与待审批任务。", "Preview: Tina is syncing your context and pending approvals over P2P.")).Style(s.FontSize(float32(size)), s.TextColor(pal.Text))
			})
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("触感反馈 (Haptics)", "Haptic feedback")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.HapticsEnabled, i18n.T("触感反馈", "Haptics"))
			})
		})
	})
}

func renderSettingsSecurityPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	snap := a.Snapshot.Get()
	quietSectionHeadingWithAction(pal, i18n.T("已配对电脑", "Paired computers"), len(snap.Hosts), i18n.T("新增", "Pair"), func() {
		a.CloseSettings()
		a.PairSheetOpen.Set(true)
	})
	if len(snap.Hosts) == 0 {
		emptyState(pal, mat, iconMonitor, i18n.T("暂无已配对电脑", "No paired computers"), i18n.T("在桌面端打开设置 → 移动端配对，扫描二维码即可建立 mTLS 加密隧道。", "Scan the desktop pairing QR code to establish an mTLS tunnel."), "", nil)
	} else {
		cardGroup(pal, mat, 0, func() {
			for i, h := range snap.Hosts {
				if i > 0 {
					insetDivider(pal, 16)
				}
				h := h
				st := snap.HostStates[h.ID]
				dotCol := pal.Subtle
				sub := h.Address()
				if st != nil && st.Status == "connected" {
					dotCol = pal.Success
					if st.ActiveRoute != "" {
						sub = fmt.Sprintf("%s (%dms) · %s", peer.RouteLabel(st.ActiveRoute, i18n.Current() == i18n.ZhCN), st.RTTMs, h.Address())
					}
				}
				ui.Row().Style(
					s.Direction(s.Horizontal),
					s.Align(s.Center),
					s.Padding(14, 16),
					s.Gap(12),
				).Children(func() {
					ui.Box().Style(s.Width(8), s.Height(8), s.Radius(4), s.Background(dotCol), s.NoShrink(true))
					ui.Column().Style(s.Grow(1), s.Gap(2)).Children(func() {
						ui.Text(h.Name).Style(s.FontSize(15), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.MaxLines(1))
						ui.Text(sub).Style(s.FontSize(12), s.TextColor(pal.Muted), s.MaxLines(1))
					})
					iconPillButton(pal, mat, iconTrash, i18n.T("移除主机", "Remove host"), false, func() {
						a.RemoveHost(h.ID)
					})
				})
			}
		})
	}

	quietSectionHeading(pal, i18n.T("本机安全", "Device security"), 0)
	cardGroup(pal, mat, 1, func() {
		ui.Column().Style(s.Padding(14, 16), s.Gap(12)).Children(func() {
			ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center)).Children(func() {
				ui.Text(i18n.T("生物识别应用锁 (Face ID / 指纹)", "Biometric lock")).Style(s.FontSize(15), s.TextColor(pal.Text), s.Grow(1))
				orcaSwitch(pal, a.BiometricOn, i18n.T("生物识别锁", "Biometric lock"))
			})
			fp := "unavailable"
			if a.Identity != nil {
				fp = a.Identity.Fingerprint
			}
			ui.Column().Style(s.Padding(10, 12), s.Gap(4), s.Background(pal.Raised), s.Radius(12)).Children(func() {
				ui.Text(i18n.T("本机 mTLS 设备标识与 SHA-256 指纹", "Device ID & SHA-256 mTLS Fingerprint")).Style(s.FontSize(11), s.TextColor(pal.Muted))
				ui.Text(a.DeviceID).Style(s.FontSize(12), s.FontWeight(s.Semibold), s.TextColor(pal.Text))
				ui.Text(fp).Style(s.FontSize(11), s.TextColor(pal.Subtle))
			})
		})
	})
}

func renderSettingsDiagnosticsPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	quietSectionHeading(pal, i18n.T("快速维护", "Quick actions"), 0)
	cardGroup(pal, mat, 0, func() {
		ui.Row().Style(s.Direction(s.Horizontal), s.Padding(14, 16), s.Gap(8), s.Wrap(true)).Children(func() {
			actionButton(pal, i18n.T("刷新全部主机", "Refresh hosts"), iconRefresh, true, false, func() {
				go a.RefreshAll()
			})
			actionButton(pal, i18n.T("清理离线凭据", "Clean stale hosts"), iconTrash, false, true, func() {
				a.ClearStaleCredentials()
			})
		})
	})

	logs := a.ConnLogs.Get()
	quietSectionHeading(pal, i18n.T("连接与握手日志", "Connection log"), len(logs))
	if len(logs) == 0 {
		emptyState(pal, mat, iconWrench, i18n.T("暂无诊断日志", "No log entries yet"), i18n.T("配对或连接主机后，mTLS / P2P / 中继诊断事件会记录在这里。", "mTLS, P2P, and relay events will appear here."), "", nil)
		return
	}
	cardGroup(pal, mat, 1, func() {
		for i, entry := range logs {
			if i >= 20 {
				break
			}
			if i > 0 {
				ui.Box().Style(s.Height(1), s.Margin(0, 14), s.Background(pal.Border))
			}
			col := pal.Muted
			switch entry.Level {
			case "ok":
				col = pal.Success
			case "warn":
				col = pal.Warning
			case "error":
				col = pal.Danger
			}
			ui.Column().Style(s.Padding(10, 14), s.Gap(2)).Children(func() {
				ui.Row().Style(s.Direction(s.Horizontal), s.Align(s.Center), s.Gap(6)).Children(func() {
					ui.Box().Style(s.Width(7), s.Height(7), s.Radius(4), s.Background(col))
					ui.Text(entry.Host).Style(s.FontSize(12), s.FontWeight(s.Semibold), s.TextColor(pal.Text), s.Grow(1))
					ui.Text(entry.At.Format("15:04:05")).Style(s.FontSize(11), s.TextColor(pal.Subtle))
				})
				ui.Text(entry.Message).Style(s.FontSize(12), s.TextColor(pal.Muted))
			})
		}
	})
}

func appVersionLabel() string {
	v := strings.TrimSpace(strings.TrimPrefix(mygo.App.Version(), "v"))
	if v == "" || v == "0.0.0" || v == "dev" {
		v = "0.6.9"
	}
	return "v" + v
}

func renderSettingsAboutPage(a *store.AppState, pal MonetPalette, mat MaterialMode) {
	cardGroup(pal, mat, 0, func() {
		ui.Column().Style(s.Padding(18), s.Gap(8)).Children(func() {
			ui.Text("TinadecOffice Mobile").Style(s.FontSize(20), s.FontWeight(s.Bold), s.TextColor(pal.Text))
			ui.Text(fmt.Sprintf("%s %s · %s v%d.%d (%s)",
				i18n.T("版本", "Version"),
				appVersionLabel(),
				i18n.T("互联协议", "Protocol"),
				peer.ProtocolMajor, peer.ProtocolMinor, peer.ALPNHTTP,
			)).Style(s.FontSize(13), s.TextColor(pal.Muted))
			ui.Text(i18n.T("基于 MyGo 原生 GPU 界面引擎、OKLCH 莫奈动态取色与 Liquid Glass 液态玻璃材质构建。支持 Lincube 账号自动发现、Denv P2P 直连与端到端加密盲转中继。", "Built with MyGo native GPU UI, OKLCH Monet dynamic color, and Liquid Glass. Supports Lincube account discovery, Denv P2P direct links, and zero-trust E2EE relay.")).Style(s.FontSize(12), s.TextColor(pal.Muted))
		})
	})
}
