// 最後更新：2027-01-02 15:09（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「自動調整」一直是粉紅色，調過了也一樣
import { Ear, RotateCcw, WandSparkles } from "lucide-react";
import EffectPanel from "../../effects/panel/EffectPanel";
import { useT } from "../../i18n";
import { DockFrame, DockHeader } from "../../shell/DockPanel";
import { useEdits } from "../../store/edits";
import { useProject } from "../../store/project";
import { useSound, type HeardTone } from "../../store/sound";
import { useSoundPanel } from "../../store/soundPanel";
import { Button, Icon, IconButton, Segmented, Select } from "../../ui/index";
import { EQ_PRESETS, eqPresetOf, LIMITS, ownComp, sameBands, START, type Band, type SoundSpec } from "../spec";
import { autoSound, clearSound, regrab, tune, tuneDenoise } from "../tune";
import Dynamics from "./Dynamics";
import { Module, Row } from "./controls";
import EqGraph from "./EqGraph";
import Loudness, { Leveling } from "./Loudness";

const close = () => useSoundPanel.getState().hide("sound");
const closeEffects = () => useSoundPanel.getState().hide("effect");

/** 「聲音」：整集的降噪、壓縮器、EQ、響度。預設在畫面最右邊、跟「效果」疊在同一欄，可以拖到別的地方停，或浮著。 */
export default function SoundPanel() {
  const t = useT();
  const mediaId = useProject((s) => s.activeMediaId);
  if (!mediaId) return null;
  return (
    <DockFrame label={t("聲音")} testid="sound">
      <Panel mediaId={mediaId} />
    </DockFrame>
  );
}

/** 「效果」：選的這一段的效果。自己一塊，可以跟聲音疊在一起，也可以拖開各佔一欄。 */
export function EffectsPanel() {
  const t = useT();
  const mediaId = useProject((s) => s.activeMediaId);
  if (!mediaId) return null;
  return (
    <DockFrame label={t("效果")} testid="effects">
      <DockHeader id="effects" title={t("效果")} onClose={closeEffects} />
      <EffectPanel mediaId={mediaId} />
    </DockFrame>
  );
}

const TONE_HZ = ["120 Hz", "300 Hz", "3.5 kHz", "10 kHz"];

/** 自動調整聽到了什麼：一句話，細節在提示裡。只在 EQ 還是它給的那一組時出現。 */
function ToneNote({ tone }: { tone: HeardTone }) {
  const t = useT();
  const lines = tone.off.map((v, i) => {
    const n = Math.round(Math.abs(v));
    return n === 0 ? t("{hz}：跟一般人聲一樣", { hz: TONE_HZ[i] }) : v > 0 ? t("{hz}：比一般人聲多 {n} dB", { hz: TONE_HZ[i], n }) : t("{hz}：比一般人聲少 {n} dB", { hz: TONE_HZ[i], n });
  });
  return (
    <p className="mt-1 flex items-center gap-1 text-[11px] text-fg/55" title={[t("聽完這集說話的音色，照它調的"), ...lines].join("\n")} data-testid="eq-heard">
      <Icon icon={Ear} size={12} className="shrink-0 text-accent" />
      <span className="truncate">{tone.words.length ? tone.words.map((w) => t(w)).join(t("、")) : t("音色正常")}</span>
    </p>
  );
}

/** EQ 的現成設定：照聽起來哪裡不對挑一個，四個點再自己拉。拉過就是「自訂」。 */
function EqPreset({ bands, heard }: { bands: readonly Band[]; heard: boolean }) {
  const t = useT();
  const now = eqPresetOf(bands);
  return (
    <span className="w-[10rem]" title={t("箭頭左邊：聽起來的問題\n箭頭右邊：選了之後會變怎樣\n挑完四個點還可以自己拉")}>
      <Select
        aria-label={t("EQ 的現成設定")}
        data-testid="eq-preset"
        value={now ?? ""}
        className="!h-6 text-xs"
        onChange={(e) => {
          const p = EQ_PRESETS.find((x) => x.id === e.target.value);
          if (!p) return;
          regrab();
          tune("EQ", (s) => ({ ...s, eq: { on: true, bands: p.bands.map((b) => ({ ...b })) } }));
        }}
      >
        {now === null && <option value="">{heard ? t("照這集調的") : t("自訂")}</option>}
        {EQ_PRESETS.map((x) => (
          <option key={x.id} value={x.id}>
            {t(x.label)}
          </option>
        ))}
      </Select>
    </span>
  );
}

function Panel({ mediaId }: { mediaId: string }) {
  const t = useT();
  const saved = useEdits((s) => s.sounds[mediaId] ?? null);
  const { dry, broken, step } = useSound();
  const tone = useSound((s) => s.tones[mediaId]);
  const spec: SoundSpec = saved ?? START;
  const { denoise, comp, eq } = spec;
  /** EQ 還是自動調整給的那一組。 */
  const heard = !!tone && eq.on && sameBands(tone.bands, eq.bands);
  const toggle = (key: "denoise" | "comp" | "eq", label: string) => (on: boolean) => {
    regrab();
    // 人自己開關壓縮器：大小聲差距就不再管它
    tune(label, (s) => (key === "comp" ? ownComp(s, { on }) : { ...s, [key]: { ...s[key], on } }));
  };

  return (
    <>
      <DockHeader id="tools" title={t("聲音")} onClose={close}>
        <IconButton icon={RotateCcw} label={t("全部關掉，增益回到自動")} iconSize={14} disabled={!saved} onClick={clearSound} />
      </DockHeader>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2.5">
        {/* 調過了也還是粉紅：整個面板最先要按的就是這顆，樣子跟右上角的「輸出」一樣 */}
        <Button variant="primary" icon={WandSparkles} loading={step !== null} onClick={() => void autoSound()} title={t("不知道怎麼調就先按\n聽完整集，自動設好下面四項\n逐段平衡和小聲拉大也一起設")} className="flex-1 whitespace-nowrap !font-semibold" data-testid="sound-auto">
          {t("自動調整")}
        </Button>
        {saved && (
          <Segmented
            size="sm"
            ariaLabel={t("比較")}
            value={dry ? "dry" : "wet"}
            onChange={(v) => useSound.setState({ dry: v === "dry" })}
            options={[
              { value: "dry", label: t("處理前") },
              { value: "wet", label: t("處理後") },
            ]}
          />
        )}
      </div>
      {broken && (
        <p className="px-3 pb-2 text-xs text-danger-ink" title={broken}>
          {t("聲音處理載不進來，請重新整理頁面")}
        </p>
      )}
      <div className={`min-h-0 overflow-y-auto transition-opacity ${dry ? "opacity-50" : ""}`}>
        <Module id="denoise" title={t("降噪")} tip={t("背景一直有冷氣、電扇聲時開\n壓低底噪，人聲更乾淨")} on={denoise.on} onToggle={toggle("denoise", "降噪")}>
          <Row label={t("雜音")} tip={t("冷氣、電扇、底噪壓低多少")} value={denoise.db} range={LIMITS.denoise} unit="dB" home={START.denoise.db} onChange={(db) => tuneDenoise("雜音", { db })} />
          <Row label={t("低頻")} tip={t("這個頻率以下的隆隆聲切掉\n0 是不切")} value={denoise.rumbleHz} range={LIMITS.rumble} unit="Hz" home={START.denoise.rumbleHz} onChange={(rumbleHz) => tuneDenoise("低頻", { rumbleHz })} />
          <Row label={t("齒音")} tip={t("刺耳的「嘶」「此」壓低多少")} value={Math.round(denoise.deess * 100)} range={[0, 100, 5]} unit="%" home={30} onChange={(v) => tuneDenoise("齒音", { deess: v / 100 })} />
        </Module>
        <Module id="comp" always title={t("壓縮器")} tip={t("聲音忽大忽小時開\n太大聲的壓小，音量才穩；變小聲的由「補償」補回")} on={comp.on} onToggle={toggle("comp", "壓縮器")}>
          <Dynamics mediaId={mediaId} spec={spec} />
        </Module>
        <Module id="eq" title="EQ" tip={t("聲音悶、不夠清楚時開\n悶就降低音，不清楚就加高音")} on={eq.on} onToggle={toggle("eq", "EQ")} side={<EqPreset bands={eq.bands} heard={heard} />}>
          <EqGraph spec={spec} />
          {heard && <ToneNote tone={tone} />}
        </Module>
      </div>
      {/* 輸出前一定要看的就是這塊：視窗矮的時候捲上面的，它留在原地 */}
      <div className={`shrink-0 pb-1.5 transition-opacity ${dry ? "opacity-50" : ""}`}>
        <Module id="loudness" title={t("響度")} tip={t("輸出前確認\n整集多大聲；選平台的目標，補償自動補到位")} on side={<Leveling />}>
          <Loudness mediaId={mediaId} />
        </Module>
      </div>
    </>
  );
}
