// 最後更新：2027-01-02 15:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：聲音那一課什麼時候教「小聲拉大」
import { afterEach, expect, it } from "vitest";
import { START } from "../sound/spec";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSound } from "../store/sound";
import { lessonOf } from "./lessons";

const ids = () => lessonOf("sound")!.steps().map((s) => s.id);
const was = [useProject.getState(), useEdits.getState(), useSound.getState()] as const;
afterEach(() => {
  useProject.setState(was[0], true);
  useEdits.setState(was[1], true);
  useSound.setState(was[2], true);
});

it("自動調整之後教「小聲拉大」；逐段平衡關著拉不動，就不教", () => {
  useProject.setState({ activeMediaId: "m", leveling: false });
  // 還沒調：先算進去，幾個點才不會調完又多一個
  expect(ids()).toEqual(["sound.open", "sound.auto", "sound.hear", "sound.lift"]);
  useEdits.setState({ sounds: { m: START } });
  expect(ids()).toEqual(["sound.open", "sound.auto", "sound.hear"]);
  useProject.setState({ leveling: true });
  expect(ids()).toEqual(["sound.open", "sound.auto", "sound.hear", "sound.lift"]);
});

it("停在「處理前」進到這一步：先換回「處理後」，拉了才聽得出來", () => {
  useSound.setState({ dry: true });
  lessonOf("sound")!.steps().find((s) => s.id === "sound.lift")!.enter!(0);
  expect(useSound.getState().dry).toBe(false);
});
