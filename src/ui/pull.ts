// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：拉桿拉到一半的值，放開才算數
// 拉桿拉到一半的值：拉的途中只有畫面和耳朵知道，放開才算數。
// 每動一格就寫進專案的話，整條時間軸、章節、存檔狀態都要跟著重算，把手會追不上滑鼠。
// 這裡不碰 React，拉桿（Slider.tsx）只是把滑鼠、鍵盤的事件轉過來，所以測得到。

export interface PullOut {
  /** 途中的值；null = 沒有在拉，照專案裡的。 */
  show: (v: number | null) => void;
  /** 算數：一次拖曳只會叫一次。 */
  commit: (v: number) => void;
}

export class Pull {
  /** 正按著滑鼠，或按著方向鍵不放。 */
  by: "pointer" | "key" | null = null;
  private value: number | null = null;
  /** 按過 Esc：到放開為止都不理。 */
  private off = false;

  constructor(private readonly out: PullOut) {}

  press(by: "pointer" | "key"): void {
    // 上一次的放開沒有收到：先算完
    if (this.by && this.by !== by) this.release();
    if (!this.by) this.off = false;
    this.by = by;
  }

  move(v: number): void {
    // 沒有按著什麼就變了（輔助工具直接設值）：沒有「放開」可以等
    if (!this.by) return this.out.commit(v);
    if (this.off) return;
    this.value = v;
    this.out.show(v);
  }

  /** 放開：先寫進專案再收掉途中的值，畫面才不會閃回原本的。 */
  release(): void {
    const v = this.value;
    this.by = null;
    this.value = null;
    if (v === null) return;
    this.out.commit(v);
    this.out.show(null);
  }

  /** 不算了，回到原本的。沒有在拉就回 false。 */
  cancel(): boolean {
    if (!this.by) return false;
    this.off = true;
    if (this.value !== null) this.out.show(null);
    this.value = null;
    return true;
  }
}
