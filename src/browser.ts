import { chromium } from 'playwright-extra';
import { BrowserContext, Page } from 'playwright';
import stealthPlugin from 'puppeteer-extra-plugin-stealth';

chromium.use(stealthPlugin());

import * as path from 'path';
import * as fs from 'fs';

let context: BrowserContext | null = null;
let currentHeadlessState: boolean | null = null;
let tabCoordinator: TabCoordinator<Page> | null = null;

// 使用專案本地的暫存 Profile，避免直接掛載使用者預設 Profile 觸發 Chrome 的安全阻擋
const USER_DATA_DIR = process.env.CHROME_USER_DATA_DIR || path.join(__dirname, '..', '.chrome-profile');

export function resolveDefaultHeadless(env: NodeJS.ProcessEnv = process.env): boolean {
    const val = (env.JOB104_HEADLESS || '').trim().toLowerCase();
    return val === 'true' || val === '1';
}

export function isProfileLockError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /ProcessSingleton|SingletonLock|profile appears to be in use|user data directory is already in use/i.test(msg);
}

export async function launchWithLockRecovery<T>(
    launchFn: () => Promise<T>,
    cleanLockFn: () => boolean
): Promise<T> {
    try {
        return await launchFn();
    } catch (err) {
        if (isProfileLockError(err) && cleanLockFn()) {
            console.error('[Browser] Detected stale profile lock on launch; cleaned SingletonLock and retrying once...');
            return await launchFn();
        }
        throw err;
    }
}

export class TabCoordinator<TPage extends { isClosed(): boolean; bringToFront?(): Promise<void> }> {
    private workerPage: TPage | null = null;
    private appPage: TPage | null = null;

    constructor(
        private readonly createPage: () => Promise<TPage>,
        private readonly listPages: () => TPage[]
    ) {}

    hasOpenApplicationPage(): boolean {
        return Boolean(this.appPage && !this.appPage.isClosed());
    }

    async getWorkerPage(initialCandidate?: TPage | null): Promise<TPage> {
        if (this.workerPage && !this.workerPage.isClosed() && this.workerPage !== this.appPage) {
            return this.workerPage;
        }
        if (initialCandidate && !initialCandidate.isClosed() && initialCandidate !== this.appPage) {
            this.workerPage = initialCandidate;
            return this.workerPage;
        }
        const reusable = this.listPages().find(p => !p.isClosed() && p !== this.appPage);
        if (reusable) {
            this.workerPage = reusable;
            return this.workerPage;
        }
        this.workerPage = await this.createPage();
        return this.workerPage;
    }

    async getApplicationPage(): Promise<TPage> {
        if (this.appPage && !this.appPage.isClosed()) {
            if (this.appPage.bringToFront) await this.appPage.bringToFront().catch(() => {});
            return this.appPage;
        }
        this.appPage = await this.createPage();
        if (this.appPage.bringToFront) await this.appPage.bringToFront().catch(() => {});
        return this.appPage;
    }

    reset(): void {
        this.workerPage = null;
        this.appPage = null;
    }
}

/**
 * 清理 Chrome profile 中殘留的 SingletonLock。
 * 當上一個 Chrome 進程異常結束時，鎖定檔案不會自動清除，
 * 導致下一次啟動時 Chrome 報錯 "Failed to create a ProcessSingleton"。
 */
function cleanSingletonLock(): boolean {
    const lockPath = path.join(USER_DATA_DIR, 'SingletonLock');
    if (fs.existsSync(lockPath)) {
        try {
            fs.unlinkSync(lockPath);
            console.error('[Browser] Removed stale SingletonLock.');
            return true;
        } catch (e) {
            console.error('[Browser] Failed to remove SingletonLock:', (e as Error).message);
            return false;
        }
    }
    return false;
}

async function ensureBrowserContext(headless: boolean = resolveDefaultHeadless()): Promise<BrowserContext> {
    // 檢查現有實例是否可用。若已經有開啟的 context，直接重複使用，避免頻繁重啟與 Windows ProcessSingleton 鎖定衝突
    if (context) {
        if (currentHeadlessState !== null && currentHeadlessState !== headless) {
            if (currentHeadlessState === false && headless === true && tabCoordinator?.hasOpenApplicationPage()) {
                console.error('[Browser] Keeping headful context active because an HITL application tab is open.');
                return context;
            }
            console.error(`[Browser] Headless state change requested (${currentHeadlessState} -> ${headless}). Re-launching context...`);
            await closeBrowser();
        } else {
            try {
                context.pages();
                return context;
            } catch (err) {
                console.error('[Browser] Existing browser context is unresponsive. Re-launching...', err);
                await closeBrowser();
            }
        }
    }

    try {
        console.error(`[Browser] Launching with userDataDir: ${USER_DATA_DIR}, headless: ${headless}`);
        const launchedContext = await launchWithLockRecovery(
            () => chromium.launchPersistentContext(USER_DATA_DIR, {
                headless: headless,
                channel: 'chrome', // 強制使用安裝的 Chrome
                args: [
                    '--no-first-run',
                    '--no-default-browser-check',
                    '--disable-popup-blocking',
                    '--disable-extensions',
                    ...(headless ? [] : ['--window-size=1280,900']),
                ],
                viewport: headless ? { width: 1280, height: 720 } : { width: 1280, height: 850 },
            }),
            cleanSingletonLock
        );

        context = launchedContext;
        tabCoordinator = new TabCoordinator<Page>(
            () => launchedContext.newPage(),
            () => launchedContext.pages()
        );

        // 監聽 context 關閉事件（如使用者手動關閉或 Chrome crash），及時重置單例變數
        launchedContext.on('close', () => {
            console.error('[Browser] BrowserContext has been closed. Resetting singleton state.');
            context = null;
            currentHeadlessState = null;
            tabCoordinator?.reset();
            tabCoordinator = null;
        });

        currentHeadlessState = headless;
        return launchedContext;
    } catch (error) {
        console.error("[Browser] Failed to launch browser context. 啟動失敗，請確認是否所有該 Profile 的 Chrome 視窗都已經關閉。");
        throw error;
    }
}

async function ensureTabCoordinator(headless: boolean): Promise<{ ctx: BrowserContext; coordinator: TabCoordinator<Page> }> {
    const ctx = await ensureBrowserContext(headless);
    if (!tabCoordinator) {
        tabCoordinator = new TabCoordinator<Page>(
            () => ctx.newPage(),
            () => ctx.pages()
        );
    }
    return { ctx, coordinator: tabCoordinator };
}

export async function getBrowserPage(headless: boolean = resolveDefaultHeadless()): Promise<Page> {
    const { ctx, coordinator } = await ensureTabCoordinator(headless);
    const pages = ctx.pages().filter(p => !p.isClosed());
    return coordinator.getWorkerPage(pages[0] ?? null);
}

export async function getApplicationPage(): Promise<Page> {
    const { coordinator } = await ensureTabCoordinator(false);
    return coordinator.getApplicationPage();
}

export async function closeBrowser(): Promise<void> {
    if (context) {
        try {
            await context.close();
        } catch (e) {
            console.error('[Browser] Error while closing context:', (e as Error).message);
        } finally {
            context = null;
            currentHeadlessState = null;
            tabCoordinator?.reset();
            tabCoordinator = null;
        }
    }
}

/**
 * 所有工具共用同一個 page。若 MCP client 平行呼叫多個工具，
 * 彼此的 page.goto 會互相覆蓋。此 lock 讓工具呼叫依序執行。
 */
let queue: Promise<unknown> = Promise.resolve();
export function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.catch(() => {});
    return result;
}

const ORIGIN_104 = 'https://www.104.com.tw';

export interface FetchIn104Result {
    status: number;
    ok: boolean;
    text: string;
    json: any;
}

/**
 * 在 104 頁面內部發送 fetch。
 *
 * 為什麼不用 page.request：Playwright 的 APIRequestContext 不帶瀏覽器指紋
 * (sec-ch-ua 等)，會被 104 WAF 直接回 403；頁內 fetch 與真人操作完全相同。
 * fetch 是 same-origin，所以必須先確保頁面停在 www.104.com.tw。
 */
export async function fetchIn104(
    url: string,
    init: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; referrer?: string } = {}
): Promise<FetchIn104Result> {
    const p = await getBrowserPage();
    if (!p.url().startsWith(ORIGIN_104)) {
        await p.goto(init.referrer || `${ORIGIN_104}/`, { waitUntil: 'domcontentloaded' });
    }
    return p.evaluate(async ({ url, method, body, referrer }) => {
        const res = await fetch(url, {
            method,
            referrer,
            credentials: 'include',
            headers: {
                'Accept': 'application/json, text/plain, */*',
                'X-Requested-With': 'XMLHttpRequest',
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch { /* 非 JSON（例如 201 空 body 或 HTML 錯誤頁） */ }
        return { status: res.status, ok: res.ok, text, json };
    }, { url, method: init.method || 'GET', body: init.body, referrer: init.referrer });
}

/**
 * 安全導航並攔截特定 API JSON 回應的通用輔助函式。
 * 解決 Playwright/Puppeteer 下若 page.goto() 失敗或逾時會遺留未處理之 Promise (UnhandledPromiseRejection)
 * 與 EventEmitter listener leak 的問題。
 */
export async function waitForJsonResponseDuringGoto(
    targetPage: {
        on: (event: 'response', fn: (res: any) => void) => any;
        off: (event: 'response', fn: (res: any) => void) => any;
        goto: (url: string, options?: any) => Promise<any>;
    },
    targetUrl: string,
    matchUrl: (responseUrl: string) => boolean,
    timeoutMs: number = 15000,
    timeoutMessage: string = 'API 回應逾時'
): Promise<any> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let handler: ((response: any) => void) | null = null;

    const cleanup = () => {
        if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
        }
        if (handler) {
            targetPage.off('response', handler);
            handler = null;
        }
    };

    const apiDataPromise = new Promise<any>((resolve, reject) => {
        timeoutId = setTimeout(() => {
            cleanup();
            reject(new Error(timeoutMessage));
        }, timeoutMs);

        handler = async (response: any) => {
            if (matchUrl(response.url())) {
                cleanup();
                try {
                    const json = await response.json();
                    resolve(json);
                } catch (e) {
                    reject(e);
                }
            }
        };

        targetPage.on('response', handler);
    });

    // Prevent UnhandledPromiseRejection if goto fails before apiDataPromise is awaited
    apiDataPromise.catch(() => {});

    try {
        await targetPage.goto(targetUrl, { waitUntil: 'domcontentloaded' });
        return await apiDataPromise;
    } finally {
        cleanup();
    }
}
