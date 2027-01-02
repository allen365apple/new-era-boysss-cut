// 最後更新：2027-01-02 15:09（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「小聲拉大」的提示先講什麼時候用
import { useRef } from "react";
import { LOUDNESS_TARGETS } from "../../analysis/exportPresets";
import { SILENCE_LUFS } from "../../analysis/meter";
import { heardLevels } from "../../engine/player";
import { useT } from "../../i18n";
import { useEdits } from "../../store/edits";
import { useProject } from "../../store/project";
import { useSound } from "../../store/sound";
import { useTranscript } from "../../store/transcript";
import { Select, Slider, Spinner, Switch } from "../../ui/index";
import { evened, liftBase, spreadOf, targetOf, type Evened } from "../live";
import { levelsOfLift, LIFT_RANGE, liftOf, outlook, START, voiceOnTarget } from "../spec";
import { regrab, setLift } from "../tune";
import { NumberBox, signed, useFrame } from "./controls";

const EVENED: Record<Evened, [say: string, tone: string]> = {
  even: ["已經很平均", "text-success"],
  better: ["有變平均", "text-success"],
  same: ["差不多沒變", "text-warning"],
  worse: ["差距變大了", "text-danger"],
};

/** 響度條：目標左邊 24、右邊 6。 */
const [BELOW, ABOVE] = [24, 6];
/** 整體差多少以內算達標：平時聽不出 1 LU 的差別。 */
const CLOSE = 1;

/** 整集多大聲、現在多大聲，跟目標差多少。 */
export default function Loudness({ mediaId }: { mediaId: string }) {
  const t = useT();
  const spec = useEdits((s) => s.sounds[mediaId] ?? START);
  const fit = useSound((s) => s.fits[mediaId]);
  const measuring = useSound((s) => s.measuring);
  const setTargetLufs = useProject((s) => s.setTargetLufs);
  useProject((s) => s.targetLufs);
  const target = targetOf();
  const short = useRef<HTMLSpanElement>(null);
  const now = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLSpanElement>(null);

  const place = (lufs: number) =>
    Math.max(0, Math.min(1, (lufs - target + BELOW) / (BELOW + ABOVE)));
  useFrame((playing) => {
    const r = playing ? heardLevels() : null;
    if (short.current) {
      short.current.style.transform = `scaleX(${r ? place(r.shortTerm) : 0})`;
      const d = r ? r.shortTerm - target : 0;
      short.current.className = `block h-full origin-left ${d > 3 ? "bg-danger" : d < -3 ? "bg-warning" : "bg-success"}`;
    }
    if (now.current) {
      now.current.style.left = `${(r ? place(r.momentary) : 0) * 100}%`;
      now.current.style.opacity = r && r.momentary > SILENCE_LUFS ? "1" : "0";
    }
    if (text.current)
      text.current.textContent =
        r && r.shortTerm > SILENCE_LUFS ? signed(r.shortTerm, 1) : "—";
  });

  const { lufs } = outlook(spec.gainDb, fit, target);
  const known = lufs > SILENCE_LUFS;
  const off = known ? lufs - target : 0;
  const music = known && voiceOnTarget(spec.gainDb, fit, target) !== null;
  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <div
          title={`${t("整集的響度")}${known ? `\n${t("跟目標差")} ${signed(off, 1)} LU` : ""}${music ? `\n${t("說話已經對準了，是配樂比較小聲。不用再調")}` : ""}`}
        >
          <div className="flex h-4 items-center gap-1.5 text-[11px] text-fg/55">
            {t("整體")}
            {measuring && <Spinner size={12} />}
          </div>
          <div className="flex items-baseline gap-1">
            <span
              data-testid="sound-overall"
              className={`mono text-[28px] font-semibold leading-8 tabular-nums ${!known ? "text-fg/30" : music || Math.abs(off) <= CLOSE ? "text-success" : off < 0 ? "text-warning" : "text-danger"}`}
            >
              {known ? signed(lufs, 1) : "—"}
            </span>
            <span className="text-[11px] text-fg/45">LUFS</span>
          </div>
        </div>
        <label className="ml-auto w-[10rem] min-w-0 shrink" title={`${t("目標響度")}\n${t("−16：Apple Podcasts 官方建議（±1）\n−14：YouTube 沒公布，外界實測的播放音量\nSpotify 沒規定 Podcast 要多大聲")}`}>
          <span className="mb-1 block h-4 text-[11px] text-fg/55">{t("目標")}</span>
          <Select
            aria-label={t("目標響度")}
            value={String(target)}
            onChange={(e) => setTargetLufs(Number(e.target.value))}
            className="text-xs"
          >
            {!LOUDNESS_TARGETS.some((x) => x.value === target) && (
              <option value={target}>{signed(target)}</option>
            )}
            {LOUDNESS_TARGETS.map((x) => (
              <option key={x.value} value={x.value}>
                {t(x.label)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div
        className="flex h-5 items-center gap-2"
        title={t("現在的響度（最近 3 秒）\n直線是目標")}
      >
        <span className="relative h-2.5 flex-1">
          <span className="absolute inset-0 overflow-hidden rounded-xs bg-well">
            <span
              ref={short}
              className="block h-full origin-left"
              style={{ transform: "scaleX(0)" }}
            />
          </span>
          <span
            ref={now}
            className="absolute inset-y-0 w-0.5 bg-fg"
            style={{ opacity: 0 }}
          />
          <span
            className="absolute -inset-y-1 w-px bg-fg/70"
            style={{ left: `${place(target) * 100}%` }}
          />
        </span>
        <span
          ref={text}
          className="mono w-10 text-right text-xs tabular-nums text-fg/75"
        >
          —
        </span>
      </div>
      <LevelRange mediaId={mediaId} />
    </div>
  );
}

/**
 * 小聲拉大：把說話小聲的地方再拉大幾 dB，每一集都是 0 到 12。前幾格收緊大小聲差距（先靠逐段平衡，
 * 不夠的由壓縮器補，會改壓縮器的設定）；收不動之後，再往右是一個字一個字往上補（ride.ts）。
 * 存的是「大小聲差距」和「再往上補多少」，跟畫面上的數字怎麼換見 spec.ts 的 liftOf、levelsOfLift。
 * 下面那行是量到的：原本差多少、照現在的設定調完大概差多少。逐段平衡關著時只是看，不能調。
 */
function LevelRange({ mediaId }: { mediaId: string }) {
  const t = useT();
  const on = useProject((s) => s.leveling);
  // 剪了東西、分析好了、動了壓縮器，量到的數字就不一樣
  useEdits((s) => s.timelines[mediaId]);
  const spec = useEdits((s) => s.sounds[mediaId] ?? START);
  useTranscript((s) => s.local[mediaId]);
  useSound((s) => s.twins);
  const spread = spreadOf(mediaId);
  const base = liftBase(mediaId);
  const lift = base ? liftOf(spec, base) : 0;
  const can = on && base !== null;
  const pull = (v: number) => base && setLift(levelsOfLift(v, base));
  return (
    <div
      data-testid="sound-range"
      title={t("小聲拉大\n小聲的地方還是太小聲，就往右拉，越右拉得越大\n0＝不另外拉，只做逐段平衡\n前幾格一段一段拉齊，不夠的由壓縮器補上（會改壓縮器的設定）\n再往右，只補說話小聲的那幾個字，換氣聲和底噪不跟著拉\n實際拉了多少看下面那行（原本差多少、調完約差多少）")}
    >
      {/* 每抓一次滑桿是一筆復原 */}
      <div onPointerDownCapture={regrab} className={`grid h-7 grid-cols-[5.5rem_minmax(0,1fr)_3.75rem] items-center gap-2 transition-opacity ${can ? "" : "pointer-events-none opacity-45"}`}>
        <span className="cursor-default select-none truncate text-xs text-fg/65" onDoubleClick={() => pull(0)}>
          {t("小聲拉大")}
        </span>
        <span className="flex [&>span]:w-full">
          <Slider label={t("小聲拉大")} value={lift} min={LIFT_RANGE[0]} max={LIFT_RANGE[1]} step={LIFT_RANGE[2]} disabled={!can} onChange={pull} className="w-full" />
        </span>
        <NumberBox label={t("小聲拉大")} value={lift} range={LIFT_RANGE} unit="dB" onChange={pull} />
      </div>
      {spread && (
        <div data-testid="sound-spread" className="-mt-0.5 flex flex-wrap justify-end gap-x-2 text-[11px] leading-4 tabular-nums text-fg/55">
          {on && <span className={EVENED[evened(spread)][1]}>{t(EVENED[evened(spread)][0])}</span>}
          <span className="mono">{on ? t("原本差 {a} dB，調完約差 {b} dB", { a: spread.before.toFixed(1), b: spread.after.toFixed(1) }) : t("原本差 {a} dB", { a: spread.before.toFixed(1) })}</span>
        </div>
      )}
    </div>
  );
}

/** 標題右邊的開關：把忽大忽小的段落拉齊。 */
export function Leveling() {
  const t = useT();
  const on = useProject((s) => s.leveling);
  const set = useProject((s) => s.setLeveling);
  return (
    <span
      className="flex items-center gap-1.5 text-xs text-fg/65"
      title={t("各段音量差很多時開\n先拉齊各段，再調到目標")}
    >
      {t("逐段平衡")}
      <Switch label={t("逐段平衡")} on={on} onChange={set} />
    </span>
  );
}
