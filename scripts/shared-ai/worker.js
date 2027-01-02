// 最後更新：2027-01-02 15:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：封面問 AI、結帳
import { DurableObject } from "cloudflare:workers";
import { Ledger } from "./ledger.js";
import { handle } from "./relay.js";

export class LedgerObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.book = new Ledger((sql, ...args) => ctx.storage.sql.exec(sql, ...args).toArray());
  }
  login(v, now) {
    return this.book.login(v, now);
  }
  logout(token) {
    return this.book.logout(token);
  }
  status(v, now) {
    return this.book.status(v, now);
  }
  begin(v, now) {
    return this.book.begin(v, now);
  }
  people(now) {
    return this.book.people(now);
  }
  turn(v) {
    return this.book.turn(v);
  }
  settle(v, now) {
    return this.book.settle(v, now);
  }
  coverAsk(v, now) {
    return this.book.coverAsk(v, now);
  }
  coverPaid(v) {
    return this.book.coverPaid(v);
  }
  coverDone(v, now) {
    return this.book.coverDone(v, now);
  }
}

export default { fetch: (req, env, ctx) => handle(req, env, ctx) };
