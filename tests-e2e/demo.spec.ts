import { expect, test, type Page } from "@playwright/test";

/**
 * Smoke test for the live demo. It fails if the page does not boot (for
 * example a ReferenceError at module load), if a console error or uncaught
 * exception appears, or if the canvas draws nothing.
 */

/** Console errors the scripted flow triggers on purpose. Anything else fails the test. */
const EXPECTED_CONSOLE_ERRORS = [/^\[NeuraRoboBridge\]:safety EMERGENCY STOP: UI e-stop$/];

/** Count non-background pixels on a canvas; a blank or cleared canvas returns ~0. */
async function canvasInk(page: Page, selector = "#viz"): Promise<{ w: number; h: number; ink: number; colors: number }> {
  return page.locator(selector).evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext("2d");
    if (!ctx || c.width === 0 || c.height === 0) return { w: c.width, h: c.height, ink: 0, colors: 0 };
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const bg = [data[0], data[1], data[2], data[3]];
    const seen = new Set<number>();
    let ink = 0;
    // Sample every 7th pixel: plenty to tell blank from drawn, cheap enough.
    for (let i = 0; i < data.length; i += 4 * 7) {
      const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!, a = data[i + 3]!;
      if (a > 0 && (Math.abs(r - bg[0]!) + Math.abs(g - bg[1]!) + Math.abs(b - bg[2]!) > 24 || a !== bg[3])) ink++;
      if (seen.size < 64) seen.add((r << 16) | (g << 8) | b);
    }
    return { w: c.width, h: c.height, ink, colors: seen.size };
  });
}

async function expectCanvasDrawn(page: Page, selector = "#viz", minInk = 200): Promise<void> {
  await expect
    .poll(async () => {
      const s = await canvasInk(page, selector);
      return s.ink > minInk && s.colors > 8;
    }, { message: `${selector} canvas should have drawn content` })
    .toBe(true);
}

/** Telemetry counters the panel publishes as data attributes. */
async function telemetryCounts(page: Page): Promise<{ intents: number; accepted: number; rejected: number }> {
  return page.locator("#telemetry").evaluate((el) => {
    const d = (el as HTMLElement).dataset;
    return { intents: Number(d.intents ?? 0), accepted: Number(d.accepted ?? 0), rejected: Number(d.rejected ?? 0) };
  });
}

test("demo boots, runs arm + humanoid skills, rejects proximity, e-stops", async ({ page }) => {
  // Two skills plus the composed chain run in real time.
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    // The safety engine logs the e-stop we press on purpose at error level.
    if (EXPECTED_CONSOLE_ERRORS.some((re) => re.test(text))) return;
    errors.push(`console.error: ${text}`);
  });
  // Keep the run hermetic: answer the Google Fonts requests locally so CI never
  // depends on the network (a failed font fetch would also log a console error).
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" })
  );

  const log = page.locator("#log");
  const skillStatus = page.locator("#skillStatus");

  await page.goto("/");
  await expect(log).toContainText("Ready — Connect, then Enable control");
  await expectCanvasDrawn(page);

  // ── Arm: connect, enable, pick object ──────────────────────
  await page.locator("#btnConnect").click();
  await expect(log).toContainText("Connected — call Enable control");
  await page.locator("#btnEnable").click();
  await expect(page.locator("[data-skill=pick_object]")).toBeEnabled();

  await page.locator("[data-skill=pick_object]").click();
  await expect(skillStatus).toContainText(/pick_object · succeeded/, { timeout: 20_000 });

  // ── Intent telemetry panel ─────────────────────────────────
  const telemetry = page.locator("#telemetry");
  await expect(telemetry).toContainText("no implant or decoder is connected");
  await expect.poll(async () => (await telemetryCounts(page)).accepted).toBeGreaterThanOrEqual(1);
  const chartBefore = await canvasInk(page, "#teleChart");
  await page.locator("#btnBurst").click();
  // The burst mixes confidences around the 0.75 threshold: 4 pass, 3 are rejected.
  await expect.poll(async () => (await telemetryCounts(page)).rejected).toBeGreaterThanOrEqual(3);
  await expect(page.locator("#teleStats")).toContainText(/rejected [3-9]/);
  await expectCanvasDrawn(page, "#teleChart", 100);
  expect((await canvasInk(page, "#teleChart")).ink).toBeGreaterThan(chartBefore.ink);

  // Dry-run ROS 2 envelopes for the commands issued so far.
  const rosList = page.locator("#rosList");
  await expect(rosList.locator(".ros-line")).not.toHaveCount(0);
  await expect(rosList).toContainText("/nrb/");

  // Composed skill chain shows as a step strip and runs to the end.
  await page.locator("[data-skill=pick_place_wave]").click();
  const chain = page.locator("#chainStrip");
  await expect(chain).toContainText("3 skills chained");
  await expect(chain.locator(".chain-node")).toHaveCount(3);
  await expect(skillStatus).toContainText(/pick_place_wave · succeeded/, { timeout: 30_000 });
  await expect(chain).toHaveAttribute("data-status", "succeeded");
  await expect(chain.locator(".chain-step.done")).toHaveCount(await chain.locator(".chain-step").count());

  // ── Proximity rejection ────────────────────────────────────
  await page.locator("#btnNearHuman").click();
  await expect(log).toContainText("Intentional goal into caregiver proximity capsule");
  await expect(log.locator(".line.tag-warn, .line.tag-err").filter({ hasText: /proximity capsule "/ })).not.toHaveCount(0);

  // ── Humanoid: reconnect, go to, confirm ────────────────────
  await page.locator("#btnHumanoid").click();
  await expect(log).toContainText("robot backend → simulated-humanoid");
  await page.locator("#btnConnect").click();
  await expect(page.locator("#btnEnable")).toBeEnabled();
  await page.locator("#btnEnable").click();
  const goTo = page.locator("[data-skill=go_to]");
  await expect(goTo).toBeVisible();
  await expect(goTo).toBeEnabled();
  await goTo.click();

  const confirm = page.locator("#btnConfirm");
  await expect(page.locator("#confirmBanner")).toHaveClass(/visible/);
  await confirm.click();
  await expect(skillStatus).toContainText(/go_to · succeeded/, { timeout: 20_000 });
  await expectCanvasDrawn(page);

  // ── Top-down view ──────────────────────────────────────────
  await page.locator("#btnVizSchema").click();
  await expect(page.locator("#btnVizSchema")).toHaveClass(/active/);
  await expectCanvasDrawn(page);

  // ── E-STOP ─────────────────────────────────────────────────
  await page.locator("#btnEstop").click();
  await expect(page.locator("#btnClear")).toBeEnabled();
  await expect(page.locator("#btnEnable")).toBeDisabled();
  await expectCanvasDrawn(page);

  expect(errors, errors.join("\n")).toEqual([]);
});

test("drone: connect, arm, confirmed take-off, envelope rejections, waypoint, e-stop lands", async ({ page }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (EXPECTED_CONSOLE_ERRORS.some((re) => re.test(text))) return;
    errors.push(`console.error: ${text}`);
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" })
  );

  const log = page.locator("#log");
  const status = page.locator("#statusText");
  const skillStatus = page.locator("#skillStatus");

  await page.goto("/");
  await expect(log).toContainText("Ready — Connect, then Enable control");

  // ── Switch to the drone ────────────────────────────────────
  await page.locator("#btnDrone").click();
  await expect(log).toContainText("robot backend → simulated-drone");
  await expect(page.locator("#btnDrone")).toHaveClass(/active/);
  await expect(page.locator("#droneControls")).toBeVisible();
  await expect(page.locator("[data-skill=pick_object]")).toBeHidden();
  await page.locator("#btnConnect").click();
  await expect(page.locator("#btnEnable")).toBeEnabled();
  await page.locator("#btnEnable").click();
  await expect(status).toContainText("drone: landed");
  await expectCanvasDrawn(page);

  // ── Arm, take off (needs confirm) ──────────────────────────
  await page.locator("[data-drone=arm]").click();
  await expect(status).toContainText("armed");
  await page.locator("[data-drone=take_off]").click();
  await expect(page.locator("#confirmBanner")).toHaveClass(/visible/);
  await expect(page.locator("#confirmText")).toContainText("take_off → climb to 1.5 m");
  await expect(status).toContainText("drone: landed"); // nothing moves before confirm
  await page.locator("#btnConfirm").click();
  await expect(skillStatus).toContainText(/take_off · succeeded/, { timeout: 15_000 });
  await expect(status).toContainText(/drone: flying · armed · alt 1\.50 m/);

  // ── Envelope rejections ────────────────────────────────────
  await page.locator("#btnKeepOut").click();
  await expect(log).toContainText('crosses keep-out zone "tree"');
  await page.locator("#btnNearHuman").click();
  await expect(log).toContainText('from "operator"');
  await page.locator("[data-kind=grasp]").click();
  await expect(log).toContainText('does not support command "set_gripper"');

  // ── Waypoint (confirm) ─────────────────────────────────────
  await page.locator("[data-drone=go_to]").click();
  await expect(page.locator("#confirmBanner")).toHaveClass(/visible/);
  await page.locator("#btnConfirm").click();
  await expect(skillStatus).toContainText(/go_to · succeeded/, { timeout: 15_000 });
  await expect(status).toContainText("pos: (1.80, -1.00, 1.50)");

  // ── Top-down view ──────────────────────────────────────────
  await page.locator("#btnVizSchema").click();
  await expectCanvasDrawn(page);
  await page.locator("#btnVizScene").click();

  // ── E-stop in the air: hover, then land under control ──────
  await page.locator("#btnEstop").click();
  await expect(status).toContainText("estop landing");
  await expect(status).toContainText("Landed after e-stop — disarmed", { timeout: 15_000 });
  await expect(page.locator("#btnClear")).toBeEnabled();
  await expectCanvasDrawn(page);

  expect(errors, errors.join("\n")).toEqual([]);
});
