import { fetchIn104, getBrowserPage, waitForJsonResponseDuringGoto } from '../browser';
import { z } from 'zod';
import { normalizeJobUrl, isJobContentApiUrl } from '../utils/url';
import { parseApplyRange } from '../utils/applyAnalysis';

export const DetailsArgsSchema = z.object({
    job_url: z.string().min(1).optional().describe("104 職缺頁面網址或職缺代碼，格式如 https://www.104.com.tw/job/xxxxx 或 xxxxx"),
    jobUrlOrId: z.string().min(1).optional().describe("job_url 的別名，支援 104 職缺網址或代碼"),
    jobInput: z.string().min(1).optional().describe("job_url 的別名，支援 104 職缺網址或代碼"),
    jobId: z.string().min(1).optional().describe("job_url 的別名，支援 104 職缺代碼")
});

export type DetailsArgs = z.infer<typeof DetailsArgsSchema>;

function extractStringOrDesc(val: any): string {
    if (!val) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'object' && typeof val.description === 'string') return val.description.trim();
    return '';
}

function extractListDescriptions(arr: any): string[] {
    if (!Array.isArray(arr)) return [];
    return arr
        .map((item: any) => (typeof item === 'string' ? item.trim() : extractStringOrDesc(item)))
        .filter(Boolean);
}

export function formatWorkPeriod(wp: any): string {
    if (!wp) return '';
    if (typeof wp === 'string') return wp.trim();
    if (typeof wp === 'object') {
        const parts: string[] = [];
        if (wp.shifts && typeof wp.shifts === 'object') {
            for (const [shiftName, detail] of Object.entries(wp.shifts)) {
                if (typeof detail === 'string' && detail.trim()) {
                    parts.push(`${shiftName} (${detail.trim()})`);
                } else if (Array.isArray(detail) && detail.length > 0) {
                    parts.push(`${shiftName} (${detail.join(', ')})`);
                } else {
                    parts.push(shiftName);
                }
            }
        }
        if (typeof wp.note === 'string' && wp.note.trim()) {
            parts.push(wp.note.trim());
        }
        return parts.join('；');
    }
    return '';
}

export function normalizeJobDetails(apiData: any, jobId: string = '') {
    const d = apiData?.data || {};
    const header = d.header || {};
    const jobDetail = d.jobDetail || {};
    const condition = d.condition || {};
    const welfare = d.welfare || {};
    const contact = d.contact || {};
    const interaction = d.interactionRecord || {};

    const regionAndAddr = `${jobDetail.addressRegion || ''}${jobDetail.addressDetail || ''}`.trim();
    const composedPlace = regionAndAddr
        ? (jobDetail.industryArea ? `${regionAndAddr}（${jobDetail.industryArea}）` : regionAndAddr)
        : (jobDetail.workPlace || '');

    const workType = Array.isArray(jobDetail.workType)
        ? extractListDescriptions(jobDetail.workType).join('、')
        : extractStringOrDesc(jobDetail.workType);

    const remoteWork = typeof jobDetail.remoteWork === 'string'
        ? jobDetail.remoteWork
        : (jobDetail.remoteWork?.description || (jobDetail.remoteWork?.type === 1 ? '完全遠端工作' : jobDetail.remoteWork?.type === 2 ? '部分遠端工作' : ''));

    const languages = Array.isArray(condition.language)
        ? condition.language.map((l: any) => {
            const langName = extractStringOrDesc(l.language) || extractStringOrDesc(l);
            const ability = extractStringOrDesc(l.ability);
            return `${langName}${ability ? ` ${ability}` : ''}`.trim();
        }).filter(Boolean)
        : [];

    return {
        jobId,
        title: header.jobName || '',
        company: header.custName || '',
        companyUrl: header.custUrl || '',
        appearDate: header.appearDate || '',
        isApplied: Boolean(header.isApplied),
        isSaved: Boolean(header.isSaved),
        applyRange: header.analysisType !== undefined ? parseApplyRange(header.analysisType).label : '',

        description: jobDetail.jobDescription || '',
        jobCategory: extractListDescriptions(jobDetail.jobCategory).join('、'),
        workPlace: composedPlace,
        landmark: jobDetail.landmark || '',
        remoteWork,
        salary: jobDetail.salary || '',
        workPeriod: formatWorkPeriod(jobDetail.workPeriod),
        workType,
        manageResp: jobDetail.manageResp || '',
        businessTrip: jobDetail.businessTrip || '',
        vacationPolicy: jobDetail.vacationPolicy || '',

        edu: extractStringOrDesc(condition.edu),
        workExp: extractStringOrDesc(condition.workExp),
        majors: extractListDescriptions(condition.major),
        specialties: extractListDescriptions(condition.specialty),
        skills: extractListDescriptions(condition.skill),
        certificates: extractListDescriptions(condition.certificate),
        languages,
        otherConditions: extractStringOrDesc(condition.other),

        welfare: welfare.welfare || '',
        tags: extractListDescriptions(welfare.tag),

        hrName: contact.hrName || '',
        replyTime: contact.reply || '',
        hrActiveStatus: interaction.lastCustReplyDesc || interaction.lastProcessedResumeDesc || ''
    };
}

export async function getJobDetails(args: DetailsArgs) {
    const rawInput = args.job_url || args.jobUrlOrId || args.jobInput || args.jobId || '';
    const normalized = normalizeJobUrl(rawInput);
    if (!normalized) {
        return { error: '無效的 104 職缺 URL 或代碼格式，應為 https://www.104.com.tw/job/xxxxx 或職缺代碼' };
    }
    const { jobId, jobUrl } = normalized;

    // 快速主路徑：透過瀏覽器頁內 fetch 直接請求 AJAX JSON（約 200ms，不需整頁渲染導航）
    try {
        const fastRes = await fetchIn104(`https://www.104.com.tw/job/ajax/content/${jobId}`, {
            referrer: jobUrl
        });
        if (fastRes.ok && fastRes.json?.data?.header) {
            return normalizeJobDetails(fastRes.json, jobId);
        }
    } catch (fastErr) {
        console.error(`[Details] Fast fetchIn104 failed, falling back to page navigation:`, (fastErr as Error).message);
    }

    // 備援路徑：整頁導航攔截 API 或 DOM 解析
    const browserPage = await getBrowserPage();
    console.error(`[Details] Navigating to ${jobUrl} (jobId: ${jobId})`);
    await browserPage.keyboard.press('Escape').catch(() => {});

    try {
        const apiData = await waitForJsonResponseDuringGoto(
            browserPage,
            jobUrl,
            (respUrl) => isJobContentApiUrl(respUrl, jobId),
            15000,
            '詳情 API 回應逾時（15秒）'
        );
        return normalizeJobDetails(apiData, jobId);
    } catch (e) {
        console.error(`[Details] API interception timed out (${(e as Error).message}), attempting DOM parsing fallback...`);
        try {
            await browserPage.waitForSelector('.job-header__title, h1', { timeout: 5000 }).catch(() => {});
            const title = await browserPage.locator('.job-header__title, h1').first().textContent().catch(() => '') || '';
            const company = await browserPage.locator('.job-header__company a, .company-name').first().textContent().catch(() => '') || '';
            const description = await browserPage.locator('.job-description__content, .job-detail-description').first().textContent().catch(() => '') || '';
            const salary = await browserPage.locator('.job-header__salary, .salary').first().textContent().catch(() => '') || '待遇面議';

            if (title) {
                return {
                    ...normalizeJobDetails({ data: {} }, jobId),
                    title: title.trim(),
                    company: company.trim(),
                    description: description.trim(),
                    salary: salary.trim()
                };
            }
        } catch (domErr) {
            console.error('[Details] DOM parsing fallback failed:', domErr);
        }
        return { error: `無法取得職缺詳情：${(e as Error).message}` };
    }
}
