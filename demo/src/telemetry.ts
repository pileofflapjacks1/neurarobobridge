/**
 * Intent telemetry panel for the live demo: a rolling chart of recent
 * intentions (confidence, accepted / rejected, gate and end-to-end latency
 * against the SLO lines), the step strip of the running skill chain, and the
 * ROS 2-shaped envelopes a dry-run Ros2TopicBackend would publish.
 *
 * Render-only: main.ts feeds it bridge events. Nothing here sends intentions
 * or commands. Simulation only — no implant or decoder is connected.
 */

export type IntentOutcome = "pending" | "accepted" | "rejected" | "confirm";

export interface IntentRecord {
  id: string;
  kind: string;
  confidence: number;
  timestamp: number;
  outcome: IntentOutcome;
  reason?: string;
  gateMs?: number;
  endToEndMs?: number;
}

export interface TelemetrySlo {
  minConfidence: number;
  maxGateMs: number;
  maxEndToEndMs: number;
}

export interface ChainStep {
  id: string;
  label: string;
  /** Composed-skill node (id prefix before "."), or the skill name. */
  node: string;
}

export interface ChainView {
  skill: string;
  status: string;
  steps: ChainStep[];
  stepIndex: number;
}

export interface Ros2Line {
  topic: string;
  type: string;
  summary: string;
  stamp: number;
}

const MAX_INTENTS = 24;
const MAX_ROS = 8;

const C = {
  bg: "#070b11",
  grid: "rgba(138,160,184,0.10)",
  label: "#8aa0b8",
  dim: "#5a6f85",
  accepted: "#3dd6c6",
  rejected: "#ff5d6c",
  confirm: "#f0b429",
  pending: "#5a6f85",
  gate: "#a594ff",
  e2e: "#5ddea0",
  slo: "#f0b429",
  breach: "#ff8a4c",
};

const SHORT: Record<string, string> = {
  move: "mv",
  grasp: "gr",
  release: "rl",
  stop: "st",
  home: "hm",
  task: "tk",
  confirm: "ok",
  reject: "no",
  cancel: "cx",
  modulate: "md",
  navigate: "nv",
  estop: "es",
};

export class IntentTelemetry {
  private records: IntentRecord[] = [];
  private ros: Ros2Line[] = [];
  private chain: ChainView | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private statsEl: HTMLElement;
  private chainEl: HTMLElement;
  private rosEl: HTMLElement;
  private raf = 0;
  private dpr = 1;
  private totals = { intents: 0, accepted: 0, rejected: 0, gateBreaches: 0, e2eBreaches: 0 };

  constructor(
    private root: HTMLElement,
    private slo: TelemetrySlo
  ) {
    root.innerHTML = `
      <div class="tele-head">
        <h2>Intent telemetry</h2>
        <div class="chip-row tele-slo">
          <span class="chip">conf ≥ ${slo.minConfidence.toFixed(2)}</span>
          <span class="chip">gate ≤ ${slo.maxGateMs}ms</span>
          <span class="chip">e2e ≤ ${slo.maxEndToEndMs}ms</span>
        </div>
      </div>
      <div class="tele-wrap"><canvas id="teleChart" aria-label="Rolling chart of recent simulated intentions: confidence, outcome, gate and end-to-end latency"></canvas></div>
      <div class="tele-legend" aria-hidden="true">
        <span><i style="background:${C.accepted}"></i>accepted</span>
        <span><i style="background:${C.rejected}"></i>rejected</span>
        <span><i style="background:${C.confirm}"></i>awaiting confirm</span>
        <span><i style="background:${C.gate}"></i>gate ms</span>
        <span><i style="background:${C.e2e}"></i>end-to-end ms</span>
        <span><i style="background:${C.breach}"></i>over SLO</span>
        <span><i class="line" style="border-color:${C.slo}"></i>threshold / SLO</span>
      </div>
      <div id="teleStats" class="status-block tele-stats">No intentions yet</div>
      <div class="tele-cols">
        <div>
          <h3>Skill chain</h3>
          <div id="chainStrip" class="chain-strip"><span class="tele-empty">No skill running</span></div>
        </div>
        <div>
          <h3>ROS 2 envelopes <span class="tele-tag">dry-run</span></h3>
          <div id="rosList" class="ros-list"><span class="tele-empty">No commands yet</span></div>
        </div>
      </div>
      <p class="hint tele-note">
        Simulated intentions from this page only — no implant or decoder is connected.
        The ROS 2 list shows what <code>Ros2TopicBackend</code> would publish for each command;
        it is kept in memory and nothing leaves the browser.
      </p>
    `;
    this.canvas = root.querySelector("#teleChart") as HTMLCanvasElement;
    this.ctx = this.canvas.getContext("2d")!;
    this.statsEl = root.querySelector("#teleStats") as HTMLElement;
    this.chainEl = root.querySelector("#chainStrip") as HTMLElement;
    this.rosEl = root.querySelector("#rosList") as HTMLElement;
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    this.resize();
  }

  // ─── Inputs (from main.ts) ─────────────────────────────────

  noteIntention(i: { id: string; kind: string; confidence: number; timestamp: number }): void {
    this.records.push({
      id: i.id,
      kind: i.kind,
      confidence: i.confidence,
      timestamp: i.timestamp,
      outcome: "pending",
    });
    while (this.records.length > MAX_INTENTS) this.records.shift();
    this.totals.intents++;
    // The bridge gates intentions synchronously: anything not rejected or held
    // for confirm by the end of this task was accepted.
    queueMicrotask(() => {
      const r = this.find(i.id);
      if (r && r.outcome === "pending") this.setOutcome(r, "accepted");
    });
    this.changed();
  }

  noteRejected(intentionId: string, reason: string): void {
    const r = this.find(intentionId);
    if (!r) return;
    r.reason = reason;
    this.setOutcome(r, "rejected");
  }

  noteAwaitingConfirm(intentionId: string): void {
    const r = this.find(intentionId);
    if (r && r.outcome === "pending") this.setOutcome(r, "confirm");
  }

  noteLatency(s: { intentionId: string; gateMs: number; endToEndMs?: number }): void {
    const r = this.find(s.intentionId);
    if (!r) return;
    if (r.gateMs === undefined) {
      r.gateMs = s.gateMs;
      if (s.gateMs > this.slo.maxGateMs) this.totals.gateBreaches++;
    }
    if (s.endToEndMs !== undefined && r.endToEndMs === undefined) {
      r.endToEndMs = s.endToEndMs;
      if (s.endToEndMs > this.slo.maxEndToEndMs) this.totals.e2eBreaches++;
    }
    this.changed();
  }

  setChain(view: ChainView | null): void {
    this.chain = view;
    this.renderChain();
  }

  noteRos2(lines: Ros2Line[]): void {
    if (!lines.length) return;
    this.ros.unshift(...lines.reverse());
    this.ros.length = Math.min(this.ros.length, MAX_ROS);
    this.renderRos();
  }

  reset(): void {
    this.records = [];
    this.ros = [];
    this.chain = null;
    this.totals = { intents: 0, accepted: 0, rejected: 0, gateBreaches: 0, e2eBreaches: 0 };
    this.renderChain();
    this.renderRos();
    this.changed();
  }

  // ─── Internals ─────────────────────────────────────────────

  private find(id: string): IntentRecord | undefined {
    for (let k = this.records.length - 1; k >= 0; k--) {
      if (this.records[k]!.id === id) return this.records[k];
    }
    return undefined;
  }

  private setOutcome(r: IntentRecord, next: IntentOutcome): void {
    if (r.outcome === next) return;
    if (r.outcome === "accepted") this.totals.accepted--;
    if (r.outcome === "rejected") this.totals.rejected--;
    if (next === "accepted") this.totals.accepted++;
    if (next === "rejected") this.totals.rejected++;
    r.outcome = next;
    this.changed();
  }

  private changed(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
      this.renderStats();
    });
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * this.dpr));
    const h = Math.max(1, Math.round(rect.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.draw();
  }

  private renderStats(): void {
    const t = this.totals;
    this.root.dataset.intents = String(t.intents);
    this.root.dataset.accepted = String(t.accepted);
    this.root.dataset.rejected = String(t.rejected);
    if (!t.intents) {
      this.statsEl.textContent = "No intentions yet";
      return;
    }
    const gates = this.records.flatMap((r) => (r.gateMs === undefined ? [] : [r.gateMs]));
    const e2es = this.records.flatMap((r) => (r.endToEndMs === undefined ? [] : [r.endToEndMs]));
    const last = this.records[this.records.length - 1];
    this.statsEl.textContent = [
      `intents ${t.intents} · accepted ${t.accepted} · rejected ${t.rejected}`,
      `gate p95 ${fmtMs(p95(gates))} · e2e p95 ${fmtMs(p95(e2es))} · SLO breaches ${t.gateBreaches + t.e2eBreaches}`,
      last
        ? `last: ${last.kind} conf ${last.confidence.toFixed(2)} → ${last.outcome}${last.reason ? ` (${truncate(last.reason, 60)})` : ""}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  private renderChain(): void {
    const c = this.chain;
    if (!c || !c.steps.length) {
      this.chainEl.innerHTML = `<span class="tele-empty">No skill running</span>`;
      this.chainEl.dataset.skill = "";
      return;
    }
    this.chainEl.dataset.skill = c.skill;
    this.chainEl.dataset.status = c.status;
    const done = c.status === "succeeded";
    const failed = c.status === "failed" || c.status === "needs_help" || c.status === "cancelled";
    // Group consecutive steps by node so a composed skill reads as a chain.
    const groups: { node: string; steps: { step: ChainStep; idx: number }[] }[] = [];
    c.steps.forEach((step, idx) => {
      const g = groups[groups.length - 1];
      if (g && g.node === step.node) g.steps.push({ step, idx });
      else groups.push({ node: step.node, steps: [{ step, idx }] });
    });
    const frag = document.createDocumentFragment();
    const head = document.createElement("div");
    head.className = "chain-head";
    head.textContent = `${c.skill} · ${c.status}${groups.length > 1 ? ` · ${groups.length} skills chained` : ""}`;
    frag.append(head);
    const strip = document.createElement("div");
    strip.className = "chain-row";
    groups.forEach((g, gi) => {
      if (gi > 0) {
        const arrow = document.createElement("span");
        arrow.className = "chain-arrow";
        arrow.textContent = "→";
        strip.append(arrow);
      }
      const node = document.createElement("div");
      node.className = "chain-node";
      const name = document.createElement("span");
      name.className = "chain-name";
      name.textContent = g.node;
      node.append(name);
      const steps = document.createElement("div");
      steps.className = "chain-steps";
      for (const { step, idx } of g.steps) {
        const s = document.createElement("i");
        const state =
          done || idx < c.stepIndex ? "done" : idx === c.stepIndex ? (failed ? "fail" : "now") : "todo";
        s.className = `chain-step ${state}`;
        s.title = step.label;
        steps.append(s);
      }
      node.append(steps);
      strip.append(node);
    });
    frag.append(strip);
    const cur = c.steps[Math.min(c.stepIndex, c.steps.length - 1)];
    const now = document.createElement("div");
    now.className = "chain-now";
    now.textContent = done ? "all steps done" : cur ? `step ${Math.min(c.stepIndex + 1, c.steps.length)}/${c.steps.length}: ${cur.label}` : "";
    frag.append(now);
    this.chainEl.replaceChildren(frag);
  }

  private renderRos(): void {
    this.rosEl.dataset.count = String(this.ros.length);
    if (!this.ros.length) {
      this.rosEl.innerHTML = `<span class="tele-empty">No commands yet</span>`;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const m of this.ros) {
      const row = document.createElement("div");
      row.className = "ros-line";
      const topic = document.createElement("span");
      topic.className = "ros-topic";
      topic.textContent = m.topic;
      const type = document.createElement("span");
      type.className = "ros-type";
      type.textContent = m.type;
      const sum = document.createElement("span");
      sum.className = "ros-sum";
      sum.textContent = m.summary;
      row.append(topic, type, sum);
      frag.append(row);
    }
    this.rosEl.replaceChildren(frag);
  }

  private draw(): void {
    const { ctx, canvas } = this;
    const d = this.dpr;
    const W = canvas.width / d;
    const H = canvas.height / d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    if (W < 40 || H < 40) return;

    const gutter = 58;
    const right = 8;
    const top = 8;
    const axis = 14;
    const plotW = W - gutter - right;
    const avail = H - top - axis;
    const gap = 8;
    const rowH = (avail - gap * 2) / 3;
    const rows = {
      conf: { y: top, h: rowH },
      gate: { y: top + rowH + gap, h: rowH },
      e2e: { y: top + (rowH + gap) * 2, h: rowH },
    };
    const slotW = plotW / MAX_INTENTS;
    const barW = Math.max(3, Math.min(14, slotW * 0.62));
    const n = this.records.length;
    const slotX = (k: number) => gutter + (MAX_INTENTS - n + k) * slotW + slotW / 2;

    const gateMax = Math.max(this.slo.maxGateMs * 1.5, ...this.records.map((r) => r.gateMs ?? 0));
    const e2eMax = Math.max(this.slo.maxEndToEndMs * 1.4, ...this.records.map((r) => r.endToEndMs ?? 0));

    ctx.font = "10px 'IBM Plex Mono', ui-monospace, monospace";
    ctx.textBaseline = "middle";

    const frame = (row: { y: number; h: number }, label: string, sub: string) => {
      ctx.fillStyle = "rgba(13,20,30,0.9)";
      ctx.fillRect(gutter, row.y, plotW, row.h);
      ctx.strokeStyle = C.grid;
      ctx.lineWidth = 1;
      ctx.strokeRect(gutter + 0.5, row.y + 0.5, plotW - 1, row.h - 1);
      ctx.fillStyle = C.label;
      ctx.textAlign = "right";
      ctx.fillText(label, gutter - 6, row.y + row.h / 2 - 6);
      ctx.fillStyle = C.dim;
      ctx.fillText(sub, gutter - 6, row.y + row.h / 2 + 6);
    };
    const threshold = (row: { y: number; h: number }, frac: number, text: string) => {
      const y = Math.round(row.y + row.h - frac * row.h) + 0.5;
      ctx.save();
      ctx.strokeStyle = C.slo;
      ctx.globalAlpha = 0.85;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(gutter, y);
      ctx.lineTo(gutter + plotW, y);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = C.slo;
      ctx.textAlign = "left";
      ctx.fillText(text, gutter + 4, Math.max(row.y + 6, y - 6));
    };

    frame(rows.conf, "conf", "0–1");
    frame(rows.gate, "gate", `0–${Math.round(gateMax)}ms`);
    frame(rows.e2e, "e2e", `0–${Math.round(e2eMax)}ms`);

    this.records.forEach((r, k) => {
      const x = slotX(k);
      const col =
        r.outcome === "accepted"
          ? C.accepted
          : r.outcome === "rejected"
            ? C.rejected
            : r.outcome === "confirm"
              ? C.confirm
              : C.pending;
      // Confidence bar, coloured by outcome.
      const ch = Math.max(2, r.confidence * rows.conf.h);
      ctx.fillStyle = col;
      ctx.globalAlpha = r.confidence < this.slo.minConfidence ? 0.6 : 0.9;
      ctx.fillRect(x - barW / 2, rows.conf.y + rows.conf.h - ch, barW, ch);
      ctx.globalAlpha = 1;
      if (r.outcome === "rejected") {
        ctx.strokeStyle = C.rejected;
        ctx.lineWidth = 1.5;
        const cy = rows.conf.y + rows.conf.h - ch - 6;
        ctx.beginPath();
        ctx.moveTo(x - 3, cy - 3);
        ctx.lineTo(x + 3, cy + 3);
        ctx.moveTo(x + 3, cy - 3);
        ctx.lineTo(x - 3, cy + 3);
        ctx.stroke();
      }
      // Gate latency.
      if (r.gateMs !== undefined) {
        const gh = Math.max(2, (r.gateMs / gateMax) * rows.gate.h);
        ctx.fillStyle = r.gateMs > this.slo.maxGateMs ? C.breach : C.gate;
        ctx.fillRect(x - barW / 2, rows.gate.y + rows.gate.h - gh, barW, gh);
      }
      // End-to-end latency (only commands the robot executed have one).
      if (r.endToEndMs !== undefined) {
        const eh = Math.max(2, (r.endToEndMs / e2eMax) * rows.e2e.h);
        ctx.fillStyle = r.endToEndMs > this.slo.maxEndToEndMs ? C.breach : C.e2e;
        ctx.fillRect(x - barW / 2, rows.e2e.y + rows.e2e.h - eh, barW, eh);
      } else if (r.outcome === "accepted" || r.outcome === "pending") {
        ctx.fillStyle = C.dim;
        ctx.fillRect(x - 1, rows.e2e.y + rows.e2e.h - 2, 2, 2);
      }
      // Kind label on the axis.
      if (slotW >= 16) {
        ctx.fillStyle = r.outcome === "rejected" ? C.rejected : C.label;
        ctx.textAlign = "center";
        ctx.fillText(SHORT[r.kind] ?? r.kind.slice(0, 2), x, H - axis / 2);
      }
    });

    threshold(rows.conf, this.slo.minConfidence, `min ${this.slo.minConfidence.toFixed(2)}`);
    threshold(rows.gate, this.slo.maxGateMs / gateMax, `${this.slo.maxGateMs}ms`);
    threshold(rows.e2e, this.slo.maxEndToEndMs / e2eMax, `${this.slo.maxEndToEndMs}ms`);

    if (!n) {
      ctx.fillStyle = C.dim;
      ctx.textAlign = "center";
      ctx.fillText("Inject an intention to see it here", gutter + plotW / 2, rows.gate.y + rows.gate.h / 2);
    }
  }
}

function p95(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
}

function fmtMs(v: number | undefined): string {
  return v === undefined ? "—" : `${Math.round(v)}ms`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
