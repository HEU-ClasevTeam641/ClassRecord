import type { CapacitorConfig } from '@capacitor/cli'

/**
 * 远程壳模式：WebView 直接加载线上站点，
 * HTTP API 和 WebSocket 复用远程站点的同源链路。
 * webDir (dist/) 仅作为 Capacitor 必需的占位目录，实际页面不使用本地资源。
 */
const config: CapacitorConfig = {
  appId: 'site.folink.classrecord',
  appName: '课堂记录助手',
  webDir: 'dist',
  server: {
    url: 'https://class.constfol.cn',
    androidScheme: 'https',
  },
}

export default config
