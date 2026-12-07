import { buildCompanyJobsUrl, CompanyDetailArgsSchema, normalizeCompanyJobs } from '../tools/company';

function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(`❌ Assertion Failed: ${message}`);
}

async function runTests() {
    console.log("🏃 Running Company Detail Enhancement Tests...");

    // 1. Schema check (with pagination defaults)
    const parsed = CompanyDetailArgsSchema.parse({
        companyInput: "1a2x6bmutz",
        keyword: "C++"
    });
    assert(parsed.keyword === "C++", "Schema accepts keyword");
    assert(parsed.page === 1 && parsed.pageSize === 50, "Schema sets default page=1, pageSize=50");

    // 2. URL building
    const urlWithoutKw = buildCompanyJobsUrl("1a2x6bmutz");
    assert(!urlWithoutKw.includes("keyword="), "URL without keyword should not contain keyword param");
    assert(urlWithoutKw.includes("page=1&pageSize=50"), "Default pagination present");

    const urlWithKwAndPage = buildCompanyJobsUrl("1a2x6bmutz", "C++", 2, 20);
    assert(urlWithKwAndPage.includes("keyword=C%2B%2B"), "URL with keyword should encode keyword");
    assert(urlWithKwAndPage.includes("page=2&pageSize=20"), "Custom pagination present");

    // 3. normalizeCompanyJobs with real 104 /api/companies/{code}/jobs payload
    const mockPayload = {
        data: {
            totalCount: 3,
            list: {
                topJobs: [],
                normalJobs: [
                    {
                        appearDate: "12/07",
                        jobName: "AI知識庫工程師",
                        jobNo: "15491296",
                        encodedJobNo: "9815s",
                        jobUrl: "https://www.104.com.tw/job/9815s",
                        jobAddrNoDesc: "台北市內湖區",
                        periodDesc: "3年以上",
                        edu: "專科",
                        analysisType: 3,
                        isSaved: false,
                        isApplied: false,
                        jobSalaryDesc: "月薪60,000以上",
                        interactionRecord: {
                            lastCustReplyDesc: "14 分鐘前聯絡過求職者"
                        }
                    },
                    {
                        appearDate: "12/07",
                        jobName: "Java 後端工程師",
                        jobNo: "98a0r",
                        jobAddrNoDesc: "台北市內湖區",
                        periodDesc: "3年以上",
                        edu: "專科",
                        analysisType: 0,
                        isSaved: true,
                        isApplied: false,
                        jobSalaryDesc: "月薪62,000~65,000元",
                        interactionRecord: {
                            lastCustReplyDesc: ""
                        }
                    }
                ]
            }
        }
    };

    const normalized = normalizeCompanyJobs(mockPayload);
    assert(normalized.total === 3, "totalCount extracted");
    assert(normalized.list.length === 2, "2 jobs normalized");
    assert(normalized.list[0].jobCode === "9815s", "encodedJobNo must take precedence over numeric jobNo");
    assert(normalized.list[0].hrActiveStatus === "14 分鐘前聯絡過求職者", "HR active status extracted");
    assert(normalized.list[0].workExp === "3年以上" && normalized.list[0].edu === "專科", "workExp and edu extracted");
    assert(normalized.list[1].applyRange === "0~5 人", "analysisType 0 must resolve to 0~5 人 instead of 未知區間");
    assert(normalized.list[1].isSaved === true, "isSaved extracted");

    console.log("✅ Company Detail Enhancement Tests Passed!");
}

runTests().catch(err => {
    console.error(err);
    process.exit(1);
});
