// 最後更新：2027-01-02 21:26（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：Windows 的上架台說明為什麼跟 Mac 不一樣
import { LOUDNESS_TARGETS } from "../analysis/exportPresets";
import { useEffect, useRef, useState } from "react";
import { BookMarked, ChevronRight, Cog } from "lucide-react";
import { api, errMessage, type AppSettings } from "../api";
import { Button, Field, Icon, Input, Modal, Select } from "../ui/index";
import { pickDirectory, pickOpenFile, toast } from "../ui";
import { useT } from "../i18n";
import { ffmpegSourceLabel } from "../ffmpegSource";
import { useUi, type Density } from "../store/ui";
import { useSettings } from "../store/settings";
import { parseHotwords } from "../analysis/hotwords";
import HotwordsDialog from "./HotwordsDialog";
import SpeechModelMenu from "../transcript/SpeechModelMenu";
import AiBackendSettings from "./AiBackendSettings";
import StudioLinkSettings, { useStudioLink } from "./StudioLinkSettings";
import { onWindows } from "../web/studioLink";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] text-fg/45">{title}</div>
      <div className="min-w-0 overflow-x-hidden rounded-md border border-fg/10 p-3 space-y-3">{children}</div>
    </div>
  );
}

export type SettingsFocus = "ffmpeg" | null;

export default function SettingsDialog({
  focus = null,
  onClose,
}: {
  focus?: SettingsFocus;
  onClose: () => void;
}) {
  // 由 DialogHost 掛載：掛著就是開著
  const open = true;
  const t = useT();
  const studio = useStudioLink();
  const ffmpegInputRef = useRef<HTMLInputElement>(null);
  const [hotwordsOpen, setHotwordsOpen] = useState(false);
  const [highlight, setHighlight] = useState<SettingsFocus>(null);
  // 被帶到某個欄位來的，那個欄位在「進階」裡
  const [more, setMore] = useState(focus !== null);

  // 從 banner / 流程列 / 狀態列進來：等 modal 進場後捲到該欄位、聚焦並高亮 1.5 秒
  useEffect(() => {
    if (!open || !focus) return;
    const el = ffmpegInputRef.current;
    const id = window.setTimeout(() => {
      el?.scrollIntoView({ block: "center" });
      el?.focus();
      setHighlight(focus);
    }, 200);
    const off = window.setTimeout(() => setHighlight(null), 1900);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(off);
    };
  }, [open, focus]);
  const s = useSettings((x) => x.s);
  const save = useSettings((x) => x.save);
  const ffmpeg = useSettings((x) => x.ffmpeg);
  const probeAll = useSettings((x) => x.probeAll);
  const density = useUi((x) => x.density);
  const setDensity = useUi((x) => x.setDensity);

  const [draft, setDraft] = useState<AppSettings>(s);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (open) setDraft(s);
  }, [open, s]);

  const patch = (p: Partial<AppSettings>) => setDraft((d) => ({ ...d, ...p }));
  const commit = async (p: Partial<AppSettings>) => {
    patch(p);
    await save(p);
  };


  const detectFfmpeg = async () => {
    setBusy("ffmpeg");
    try {
      await save({ ffmpeg_path: draft.ffmpeg_path?.trim() || null });
      const r = await api.ffmpegDetect(draft.ffmpeg_path?.trim() || null);
      await probeAll();
      if (r.found) toast.success(`ffmpeg ${r.version}（${r.source}）`);
      else toast.error(t("找不到 ffmpeg"));
    } catch (e) {
      toast.error(errMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const hotwords = parseHotwords(draft.hotwords);
  const hotwordCount = hotwords.length;
  const hotwordPreview = hotwords.slice(0, 4).join("、") + (hotwordCount > 4 ? "…" : "");

  return (
    <>
    <Modal
      open={open}
      onClose={onClose}
      title={t("設定")}
      icon={Cog}
      size="md"
      footer={
        <Button variant="primary" onClick={onClose}>
          {t("關閉")}
        </Button>
      }
    >
      <div className="space-y-4">
        <Section title={t("AI")}>
          <AiBackendSettings className="rounded-md border border-fg/10" />
        </Section>

        {/* Windows 沒有上架工作台，也就沒有地方拿連接碼 */}
        {studio.link && !(onWindows() && studio.link.phase === "off") && (
          <Section title={t("上架工作台")}>
            <StudioLinkSettings link={studio.link} setLink={studio.setLink} />
          </Section>
        )}

        <Section title={t("輸出")}>
          <Field label={t("輸出資料夾")}>
            <div className="flex gap-2">
              <Input value={draft.output_dir ?? ""} placeholder={t("跟音檔放一起")} readOnly className="flex-1" />
              <Button
                variant="ghost"
                onClick={async () => {
                  const d = await pickDirectory();
                  if (d) void commit({ output_dir: d });
                }}
              >
                {t("選擇資料夾")}
              </Button>
              {draft.output_dir && (
                <Button variant="ghost" onClick={() => void commit({ output_dir: null })}>
                  {t("清除")}
                </Button>
              )}
            </div>
          </Field>
          <Field label={t("目標響度")} hint={t("輸出時把整集音量調到平台要的大小")}>
            <Select value={String(draft.target_lufs)} onChange={(e) => void commit({ target_lufs: Number(e.target.value) })}>
              {LOUDNESS_TARGETS.map((x) => (
                <option key={x.value} value={x.value}>
                  {t(x.label)}
                </option>
              ))}
            </Select>
          </Field>
        </Section>

        <Section title={t("逐字稿")}>
          <Field label={t("辨識模型")}>
            <SpeechModelMenu variant="secondary" />
          </Field>
          <Field label={t("語言")}>
            <Select value={draft.asr_language} onChange={(e) => void commit({ asr_language: e.target.value })}>
              <option value="zh">{t("中文（可夾英文）")}</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
              <option value="auto">{t("自動判斷")}</option>
            </Select>
          </Field>
          <Field label={t("詞表")} hint={t("人名、產品名、術語：讓辨識器聽得對，聽錯的自動改回來")}>
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate text-[12px] text-fg/55" title={draft.hotwords}>
                {hotwordCount ? t("{n} 個詞：{list}", { n: hotwordCount, list: hotwordPreview }) : t("詞表還是空的")}
              </span>
              <Button variant="ghost" icon={BookMarked} onClick={() => setHotwordsOpen(true)}>
                {t("維護")}
              </Button>
            </div>
          </Field>
        </Section>

        <details open={more} onToggle={(e) => setMore(e.currentTarget.open)} className="group">
          <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded px-1 text-xs text-fg/60 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent/60 [&::-webkit-details-marker]:hidden">
            <Icon icon={ChevronRight} size={14} className="transition-transform group-open:rotate-90" />
            {t("進階")}
          </summary>
          <div className="mt-1 min-w-0 space-y-3 overflow-x-hidden rounded-md border border-fg/10 p-3">
            <Field
              label="ffmpeg"
              hint={
                ffmpeg?.found
                  ? `${ffmpeg.version} · ${ffmpegSourceLabel(ffmpeg.source)} · ${ffmpeg.ffmpeg_path}`
                  : t("找不到 ffmpeg；請安裝或指定 ffmpeg.exe / 其所在資料夾")
              }
            >
              <div className="flex gap-2">
                <Input
                  ref={ffmpegInputRef}
                  value={draft.ffmpeg_path ?? ""}
                  onChange={(e) => patch({ ffmpeg_path: e.target.value })}
                  placeholder={t("自動尋找")}
                  className={`flex-1 transition-shadow ${highlight === "ffmpeg" ? "ring-2 ring-accent" : ""}`}
                  spellCheck={false}
                />
                <Button
                  variant="ghost"
                  onClick={async () => {
                    const p = await pickOpenFile([{ name: "ffmpeg", extensions: ["exe", "*"] }]);
                    if (p) patch({ ffmpeg_path: p });
                  }}
                >
                  …
                </Button>
                <Button onClick={() => void detectFfmpeg()} loading={busy === "ffmpeg"}>
                  {t("偵測")}
                </Button>
              </div>
            </Field>
            <Field label={t("介面密度")}>
              <Select value={density} onChange={(e) => setDensity(e.target.value as Density)}>
                <option value="compact">{t("緊湊")}</option>
                <option value="normal">{t("標準")}</option>
                <option value="comfortable">{t("寬鬆")}</option>
              </Select>
            </Field>
          </div>
        </details>
      </div>
    </Modal>
    {hotwordsOpen && <HotwordsDialog onClose={() => setHotwordsOpen(false)} />}
    </>
  );
}
