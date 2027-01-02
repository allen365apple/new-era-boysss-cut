// 最後更新：2027-01-02 14:30（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：畫得像真的鍵帽的快捷鍵，和最常用那八個的總表
import { useT } from "../i18n";
import { BASIC_KEYS, shortcutOf } from "../commands/basicKeys";
import { capsOf } from "../commands/shortcut";

export interface KeyCapsProps {
  caps: readonly string[];
  size?: "md" | "lg";
  /** 現在壓著的那幾顆。 */
  down?: readonly string[];
  /** 按對了。 */
  ok?: boolean;
}

/** 一組鍵帽：⌘ 一顆、B 一顆。 */
export default function KeyCaps({ caps, size = "md", down = [], ok = false }: KeyCapsProps) {
  return (
    <span className="key-caps" data-size={size} data-ok={ok || undefined} data-testid="key-caps">
      {caps.map((c, i) => (
        <kbd key={i} className={`key-cap ${c.length > 1 ? "wide" : ""} ${down.includes(c) ? "down" : ""}`}>
          {c}
        </kbd>
      ))}
    </span>
  );
}

/** 最常用的那幾個，一格一個。 */
export function KeyWall() {
  const t = useT();
  return (
    <ul className="key-wall" data-testid="key-wall">
      {BASIC_KEYS.map((k) => (
        <li key={k.id}>
          <KeyCaps caps={capsOf(shortcutOf(k))} />
          <span>{t(k.does)}</span>
        </li>
      ))}
    </ul>
  );
}
