import {
    TabCoordinator,
    resolveDefaultHeadless,
    isProfileLockError,
    launchWithLockRecovery
} from '../browser';

function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(`❌ Assertion Failed: ${message}`);
}

class FakePage {
    closed = false;
    broughtToFront = 0;
    constructor(public id: string) {}
    isClosed() { return this.closed; }
    async bringToFront() { this.broughtToFront++; }
}

async function runTests() {
    console.log("🏃 Running Browser Tab Isolation & Lock Recovery Tests...");

    // 1. Default headless env resolution
    assert(resolveDefaultHeadless({}) === false, "Default headless is false when env unset");
    assert(resolveDefaultHeadless({ JOB104_HEADLESS: "true" }) === true, "JOB104_HEADLESS=true enables headless");
    assert(resolveDefaultHeadless({ JOB104_HEADLESS: "1" }) === true, "JOB104_HEADLESS=1 enables headless");
    assert(resolveDefaultHeadless({ JOB104_HEADLESS: "false" }) === false, "JOB104_HEADLESS=false stays headful");

    // 2. TabCoordinator ensures workerPage never clobbers an open applicationPage
    const pages: FakePage[] = [new FakePage("tab-initial")];
    let seq = 1;
    const coord = new TabCoordinator<FakePage>(
        async () => {
            const p = new FakePage(`tab-new-${seq++}`);
            pages.push(p);
            return p;
        },
        () => pages.filter(p => !p.isClosed())
    );

    const worker1 = await coord.getWorkerPage(pages[0]);
    assert(worker1.id === "tab-initial", "First worker reuses initial page");

    const appPage = await coord.getApplicationPage();
    assert(appPage.id !== worker1.id, "Application page must open in a dedicated tab separate from workerPage");
    assert(appPage.broughtToFront === 1, "Application page brought to front for human review");

    // Even if worker1 gets closed accidentally, getWorkerPage must NOT hijack the open appPage!
    worker1.closed = true;
    const worker2 = await coord.getWorkerPage();
    assert(worker2.id !== appPage.id, "New worker page must NOT hijack active HITL application tab");

    // Calling getApplicationPage again reuses the dedicated application tab if still open
    const appPage2 = await coord.getApplicationPage();
    assert(appPage2.id === appPage.id, "Open application tab reused for subsequent prepare_application");
    assert(appPage2.broughtToFront === 2, "Reused application page brought to front again");

    // If appPage is closed by human, getApplicationPage opens a fresh tab
    appPage.closed = true;
    const appPage3 = await coord.getApplicationPage();
    assert(appPage3.id !== appPage.id && appPage3.id !== worker2.id, "Closed application tab triggers a fresh application tab");
    assert(appPage3.broughtToFront === 1, "Fresh application tab brought to front");

    // 3. Safe SingletonLock recovery (launch-first, clean-only-on-lock-error)
    assert(isProfileLockError(new Error("Failed to create a ProcessSingleton for your profile directory")), "Detects ProcessSingleton error");
    assert(!isProfileLockError(new Error("Executable doesn't exist")), "Does not misclassify missing executable error");

    let launchCalls = 0;
    let lockCleaned = 0;
    const recovered = await launchWithLockRecovery(
        async () => {
            launchCalls++;
            if (launchCalls === 1) {
                throw new Error("Failed to create a ProcessSingleton for your profile directory.");
            }
            return "CONTEXT_OK";
        },
        () => {
            lockCleaned++;
            return true;
        }
    );
    assert(recovered === "CONTEXT_OK" && launchCalls === 2 && lockCleaned === 1, "Should clean lock and retry once on ProcessSingleton failure");

    // Non-lock error should NOT call cleanLockFn and should rethrow
    let nonLockCleaned = 0;
    let threwNonLock = false;
    try {
        await launchWithLockRecovery(
            async () => { throw new Error("Executable doesn't exist"); },
            () => { nonLockCleaned++; return true; }
        );
    } catch {
        threwNonLock = true;
    }
    assert(threwNonLock && nonLockCleaned === 0, "Non-lock error must propagate without cleaning SingletonLock");

    // Healthy launch should NEVER touch SingletonLock
    let healthyCleaned = 0;
    await launchWithLockRecovery(async () => "OK", () => { healthyCleaned++; return true; });
    assert(healthyCleaned === 0, "Healthy launch must NOT unconditionally delete SingletonLock");

    console.log("✅ All Browser Tab Isolation & Lock Recovery Tests Passed!");
}

runTests().catch(err => {
    console.error(err);
    process.exit(1);
});
