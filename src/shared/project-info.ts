/**
 * 项目元信息：所有「关于」面板统一从这里取，避免多处硬编码
 */
import pkg from '../../package.json'

/** 扩展版本号：取自 manifest，非扩展环境（如测试）回退到 package.json */
export const EXTENSION_VERSION = globalThis.chrome?.runtime?.getManifest?.()?.version || pkg.version

export const PROJECT_REPO_URL = 'https://github.com/xingxiulaomo/115m'
export const PROJECT_TELEGRAM_URL = 'https://t.me/+1hV-bWMsKJxhNjk1'

/** 供链接文字展示的短地址 */
export const PROJECT_REPO_LABEL = 'github.com/xingxiulaomo/115m'
export const PROJECT_TELEGRAM_LABEL = 't.me/+1hV-bWMsKJxhNjk1'