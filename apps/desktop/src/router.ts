import { defineComponent } from 'vue'
import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'

export const HomeSurfaceRouteSlot = defineComponent({
  name: 'HomeSurfaceRouteSlot',
  render: () => null,
})

export const appRoutes: RouteRecordRaw[] = [
  // Primary user-facing surfaces: Project Workspace as single main axis (Chat / Spatial Canvas / Board) + Settings
  {
    path: '/',
    component: () => import('./pages/HomePage.vue'),
    children: [
      {
        path: '',
        name: 'home',
        meta: { homeSurface: 'chat' },
        component: HomeSurfaceRouteSlot,
      },
      {
        path: 'board',
        name: 'board',
        meta: { homeSurface: 'board' },
        component: HomeSurfaceRouteSlot,
      },
      {
        path: 'projects/:projectId',
        name: 'project-hub',
        meta: { homeSurface: 'project-hub' },
        component: HomeSurfaceRouteSlot,
      },
    ],
  },
  {
    path: '/space',
    name: 'space',
    redirect: (to) => ({
      path: '/',
      query: {
        ...to.query,
        canvas: 'expanded',
      },
    }),
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('./pages/SettingsPage.vue'),
  },

  // Electron child-window & Pop-out Companion Control Window routes
  {
    path: '/panel',
    name: 'detached-panel',
    component: () => import('./pages/DetachedPanelPage.vue'),
  },
  {
    path: '/pet',
    name: 'desktop-pet',
    component: () => import('./pages/DesktopPetPage.vue'),
  },
  {
    path: '/companion',
    name: 'companion',
    component: () => import('./pages/CompanionPage.vue'),
  },

  // Legacy deep-link redirects -> unified Project Workspace (with Companion Fast Drawer for /companion-center)
  {
    path: '/companion-center',
    name: 'companion-center',
    redirect: (to) => ({
      path: '/',
      query: {
        ...to.query,
        companion: 'drawer',
      },
    }),
  },
  { path: '/agent-center', redirect: '/settings' },
  {
    path: '/workbench',
    redirect: (to) => ({
      path: '/',
      query: {
        ...to.query,
        canvas: 'expanded',
      },
    }),
  },
  { path: '/code-editor', redirect: '/' },
  { path: '/snapshots', redirect: '/' },
  { path: '/governance', redirect: '/' },
  { path: '/recovery/:actionId', redirect: '/' },
  { path: '/library', redirect: '/' },
  { path: '/memory', redirect: '/' },
  { path: '/market', redirect: '/' },
  { path: '/market/skills', redirect: '/' },
  { path: '/market/mcp', redirect: '/' },
  { path: '/buddy', redirect: '/companion-center' },
  { path: '/debug-studio', redirect: '/' },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes: appRoutes,
})

export default router
