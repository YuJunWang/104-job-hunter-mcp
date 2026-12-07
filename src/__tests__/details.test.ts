import { normalizeJobDetails, formatWorkPeriod, DetailsArgsSchema } from '../tools/details';

function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(`❌ Assertion Failed: ${message}`);
}

async function runTests() {
    console.log("🏃 Running Job Details Normalization Tests...");

    // Real 104 /job/ajax/content/{slug} payload shape verified 2026-12-07
    const mockApiPayload = {
        data: {
            header: {
                jobName: "AI知識庫工程師",
                appearDate: "2026/12/07",
                custName: "致力科技股份有限公司",
                custUrl: "https://www.104.com.tw/company/1a2x6bl55e",
                analysisType: 3,
                isSaved: false,
                isApplied: false
            },
            jobDetail: {
                jobDescription: "維護與優化公司 AI 知識庫",
                jobCategory: [
                    { code: "2007001018", description: "數據分析師／資料分析師" },
                    { code: "2007001020", description: "AI工程師" }
                ],
                salary: "月薪60,000元以上",
                workType: ["全職"],
                addressRegion: "台北市內湖區",
                addressDetail: "洲子街55號12樓",
                industryArea: "內湖科技園區",
                landmark: "距捷運港墘站約180公尺",
                manageResp: "不需負擔管理責任",
                businessTrip: "需出差，一年累積時間約一個月以下",
                vacationPolicy: "依公司規定",
                workPeriod: {
                    shifts: { "日班": "09:00~18:00" },
                    note: "午休一小時"
                },
                remoteWork: { type: 2, description: "部分遠端工作" }
            },
            condition: {
                workExp: "3年以上",
                edu: "專科以上",
                major: ["資訊工程相關", "資訊管理相關"],
                specialty: [
                    { code: "12001002016", description: "Github" },
                    { code: "12001002021", description: "Claude" },
                    { code: "12001003025", description: "Java" }
                ],
                skill: [
                    { code: "11009005015", description: "提示工程" },
                    { code: "11009005016", description: "生成式AI" }
                ],
                certificate: [{ code: "1", description: "AWS Certified" }],
                language: [{ language: "英文", ability: "中等" }],
                other: "熟悉 RAG 與向量資料庫尤佳"
            },
            welfare: {
                welfare: "彈性上下班",
                tag: [{ description: "年終獎金" }, { description: " " }]
            },
            contact: {
                hrName: "致力總經理室",
                reply: "3個工作天內主動聯繫"
            },
            interactionRecord: {
                lastProcessedResumeDesc: "",
                lastCustReplyDesc: "14 分鐘前聯絡過求職者"
            }
        }
    };

    const res = normalizeJobDetails(mockApiPayload, "9815s");

    assert(res.jobId === "9815s", "jobId preserved");
    assert(res.appearDate === "2026/12/07", "appearDate extracted");
    assert(res.applyRange === "11~30 人", "applyRange mapped from header.analysisType");
    assert(res.workPlace === "台北市內湖區洲子街55號12樓（內湖科技園區）", `workPlace composed properly, got: ${res.workPlace}`);
    assert(res.landmark === "距捷運港墘站約180公尺", "landmark extracted");
    assert(res.edu === "專科以上", `direct string condition.edu supported, got: ${res.edu}`);
    assert(res.workExp === "3年以上", `direct string condition.workExp supported, got: ${res.workExp}`);
    assert(res.specialties.length === 3 && res.specialties.includes("Claude"), "condition.specialty extracted");
    assert(res.skills.length === 2 && res.skills.includes("提示工程"), "condition.skill extracted");
    assert(res.majors.length === 2 && res.majors[0] === "資訊工程相關", "condition.major extracted");
    assert(res.certificates[0] === "AWS Certified", "condition.certificate extracted");
    assert(res.languages[0] === "英文 中等", `language formatted properly, got: ${res.languages[0]}`);
    assert(res.otherConditions === "熟悉 RAG 與向量資料庫尤佳", "condition.other extracted");
    assert(typeof res.workPeriod === "string" && res.workPeriod.includes("日班"), `workPeriod formatted as string: ${res.workPeriod}`);
    assert(res.workType === "全職", `workType formatted as string: ${res.workType}`);
    assert(res.remoteWork === "部分遠端工作", `remoteWork formatted: ${res.remoteWork}`);
    assert(res.hrActiveStatus === "14 分鐘前聯絡過求職者", "hrActiveStatus extracted");
    assert(res.tags.length === 1 && res.tags[0] === "年終獎金", "empty welfare tags filtered out");

    // Legacy object fallback test for condition.edu / condition.workExp & empty shifts
    assert(formatWorkPeriod({ shifts: { "日班": [] }, note: "" }) === "日班", "empty shift array formats cleanly");
    const legacyRes = normalizeJobDetails({
        data: {
            jobDetail: { workPlace: "台北市信義區", remoteWork: { type: 1 } },
            condition: {
                edu: { description: "大學" },
                workExp: { description: "不拘" },
                language: [{ language: { description: "英文" }, ability: { description: "精通" } }]
            }
        }
    }, "legacy1");
    assert(legacyRes.workPlace === "台北市信義區", "fallback workPlace supported");
    assert(legacyRes.remoteWork === "完全遠端工作", "remoteWork type 1 fallback supported");
    assert(legacyRes.edu === "大學" && legacyRes.workExp === "不拘", "legacy object condition.edu/workExp supported");
    assert(legacyRes.languages[0] === "英文 精通", "legacy object language supported");

    // Schema alias compatibility
    assert(DetailsArgsSchema.parse({ job_url: "9815s" }).job_url === "9815s", "job_url accepted");
    assert(DetailsArgsSchema.parse({ jobUrlOrId: "9815s" }).jobUrlOrId === "9815s", "jobUrlOrId alias accepted");
    assert(DetailsArgsSchema.parse({ jobInput: "9815s" }).jobInput === "9815s", "jobInput alias accepted");
    assert(DetailsArgsSchema.parse({ jobId: "9815s" }).jobId === "9815s", "jobId alias accepted");

    console.log("✅ All Job Details Normalization Tests Passed!");
}

runTests().catch(err => {
    console.error(err);
    process.exit(1);
});
