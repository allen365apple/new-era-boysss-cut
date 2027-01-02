// 最後更新：2027-01-02 15:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：封面每問一次 AI 就記一次，沒人來問結果也照實際花的結
//
// 帳本。放在一個 Durable Object 裡：全部人的請求排成一列，一次只有一個在改，
// 所以「看還剩多少」和「先扣下來」中間插不進別人，同時按也衝不過上限。
//
// 做法是先扣再做：照這件工作最貴會花多少先扣，做完再照 Google 說的用量退回多扣的。
// 沒拿到用量（斷線、逾時）就不退。錢一律用「百萬分之一美元」的整數，不會有小數誤差。
// 只記誰、什麼時候、哪一種工作、用了多少，不記任何內容。

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** 這麼久還沒回報做完的，不再算「正在做」；扣的錢照算。 */
const STUCK = 10 * MIN;
/** 封面這麼久還沒做完就照目前花的結掉，多扣的退回去。排隊加上做，最久也不會超過。 */
const COVER_LATE = 120 * MIN;
/** 權杖用這麼久就要再輸入一次通行碼。 */
const TOKEN_DAYS = 90;
const MAX_PEOPLE = 50;
/** 全部的人加起來一天錯這麼多次，就先不讓新的電腦登入。換 IP 也繞不過；登入過的照常用。 */
const ALL_WRONG = 30;

/** 台北時間的月份。 */
export const monthOf = (now) => new Date(now + 8 * 3600e3).toISOString().slice(0, 7);
/** 下個月 1 日 00:00（台北時間）。 */
export function nextMonth(now) {
  const d = new Date(now + 8 * 3600e3);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 8 * 3600e3;
}

export class Ledger {
  /** run(sql, ...args) 回一列一列的物件。 */
  constructor(run) {
    this.run = run;
    run(`CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT UNIQUE NOT NULL, token TEXT UNIQUE, pass TEXT NOT NULL, name TEXT NOT NULL, made INTEGER NOT NULL, seen INTEGER NOT NULL, off INTEGER NOT NULL DEFAULT 0)`);
    run(`CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT NOT NULL, who INTEGER NOT NULL, name TEXT NOT NULL, purpose TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, ended INTEGER, cost INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, tin INTEGER, tout INTEGER, state TEXT NOT NULL)`);
    run(`CREATE INDEX IF NOT EXISTS jobs_month ON jobs (month, who)`);
    run(`CREATE INDEX IF NOT EXISTS jobs_at ON jobs (at)`);
    run(`CREATE TABLE IF NOT EXISTS tries (who TEXT PRIMARY KEY, bad INTEGER NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL)`);
  }

  one(sql, ...args) {
    return this.run(sql, ...args)[0];
  }

  // ---- 通行碼 ----

  /**
   * 對一次通行碼。good = 轉送口比對的結果。鎖著的時候，就算這次是對的也不說，不能拿來慢慢猜。
   * 同一個地方錯 5 次鎖 15 分鐘，全部加起來錯 ALL_WRONG 次鎖一小時；之後每再錯一次加倍，最多一天。
   * 同一台電腦再登入還是同一個人，這個月用掉的不會重算。
   */
  login({ good, pass, from, token, device, name }, now) {
    for (const who of [from, "*"]) {
      const t = this.one("SELECT until FROM tries WHERE who = ?", who);
      if (t && t.until > now) return { code: "locked", until: t.until };
    }
    if (!good) {
      const until = Math.max(this.missed(from, 5, 15 * MIN, now), this.missed("*", ALL_WRONG, 60 * MIN, now));
      return until > now ? { code: "locked", until } : { code: "wrong" };
    }
    this.run("DELETE FROM tries WHERE who = ?", from);
    if (this.one("SELECT off FROM people WHERE device = ?", device)?.off) return { code: "off" };
    this.run("DELETE FROM jobs WHERE at < ?", now - 400 * DAY);
    this.run("INSERT INTO people (device, token, pass, name, made, seen) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (device) DO UPDATE SET token = excluded.token, pass = excluded.pass, name = excluded.name, made = excluded.made, seen = excluded.seen", device, token, pass, name, now, now);
    // 太多台的話，最久沒用的先登出
    this.run("UPDATE people SET token = NULL WHERE token IS NOT NULL AND id NOT IN (SELECT id FROM people WHERE token IS NOT NULL ORDER BY seen DESC, id DESC LIMIT ?)", MAX_PEOPLE);
    return { ok: true };
  }

  missed(who, most, lock, now) {
    const t = this.one("SELECT bad, at FROM tries WHERE who = ?", who);
    const bad = (t && now - t.at < DAY ? t.bad : 0) + 1;
    const until = bad >= most ? now + Math.min(DAY, lock * 2 ** Math.min(bad - most, 7)) : 0;
    this.run("INSERT INTO tries (who, bad, at, until) VALUES (?, ?, ?, ?) ON CONFLICT (who) DO UPDATE SET bad = excluded.bad, at = excluded.at, until = excluded.until", who, bad, now, until);
    return until;
  }

  logout(token) {
    this.run("UPDATE people SET token = NULL WHERE token = ?", token);
    return { ok: true };
  }

  /** 這張權杖是誰的。換過通行碼就不認；被停用的會說。 */
  who(token, pass, now) {
    const p = this.one("SELECT id, name, off FROM people WHERE token = ? AND pass = ? AND made > ?", token, pass, now - TOKEN_DAYS * DAY);
    if (!p) return { code: "login" };
    if (p.off) return { code: "off" };
    this.run("UPDATE people SET seen = ? WHERE id = ?", now, p.id);
    return p;
  }

  // ---- 管理的人看的 ----

  /** 每一台這個月用了多少。 */
  people(now) {
    this.sweep(now);
    return this.run("SELECT p.id, p.name, p.made, p.seen, p.off, (SELECT COALESCE(SUM(cost), 0) FROM jobs WHERE who = p.id AND month = ?) AS cost, (SELECT COUNT(*) FROM jobs WHERE who = p.id AND month = ?) AS jobs FROM people p ORDER BY cost DESC, p.id", monthOf(now), monthOf(now));
  }

  /** 停用一台，或開回來。停用的那台再輸入通行碼也登不進去。 */
  turn({ id, off }) {
    this.run("UPDATE people SET off = ? WHERE id = ?", off ? 1 : 0, id);
    return { ok: !!this.one("SELECT id FROM people WHERE id = ?", id) };
  }

  // ---- 錢 ----

  spent(month, who) {
    const r = who === undefined ? this.one("SELECT SUM(cost) AS n FROM jobs WHERE month = ?", month) : this.one("SELECT SUM(cost) AS n FROM jobs WHERE month = ? AND who = ?", month, who);
    return Number(r?.n ?? 0);
  }

  status({ token, pass }, now) {
    const p = this.who(token, pass, now);
    if (p.code) return p;
    this.sweep(now);
    const month = monthOf(now);
    return { ok: true, who: p.id, spent: this.spent(month), mine: this.spent(month, p.id) };
  }

  /** 先扣 hold。扣不下去就不准做。整個方法中間沒有等待，所以不會跟別人交錯。 */
  begin({ token, pass, purpose, model, hold, limits }, now) {
    const p = this.who(token, pass, now);
    if (p.code) return p;
    this.sweep(now);
    const month = monthOf(now);
    const left = limits.all - this.spent(month);
    const mine = limits.person - this.spent(month, p.id);
    // 剩的連最便宜的一件都做不了，就說用完；做不了這一件但還有剩，要講清楚不一樣
    if (left < hold) return { code: left < limits.least ? "spent" : "short" };
    if (mine < hold) return { code: mine < limits.least ? "mine" : "short" };
    const count = (sql, ...args) => Number(this.one(`SELECT COUNT(*) AS n FROM jobs WHERE ${sql}`, ...args).n);
    if (count("at > ? AND who = ?", now - MIN, p.id) >= limits.personMinute || count("at > ?", now - MIN) >= limits.allMinute) return { code: "busy" };
    // 封面在主機排隊，一張可能十幾分鐘，不佔文字工作的位子；錢照扣，張數由主機管
    const open = "at > ? AND ended IS NULL AND purpose != 'cover'";
    if (purpose !== "cover" && (count(`${open} AND who = ?`, now - STUCK, p.id) >= limits.personOpen || count(open, now - STUCK) >= limits.allOpen)) return { code: "busy" };
    const r = this.one("INSERT INTO jobs (month, who, name, purpose, model, at, cost, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'open') RETURNING id", month, p.id, p.name, purpose, model, now, hold);
    return { ok: true, id: Number(r.id) };
  }

  /** 做完了。cost 是 null 就是不知道用了多少：扣的不退。算在開始的那個月。同一件只結一次。 */
  settle({ id, cost, tin = null, tout = null, state }, now) {
    this.run("UPDATE jobs SET ended = ?, cost = COALESCE(?, cost), tin = ?, tout = ?, state = ? WHERE id = ? AND ended IS NULL", now, cost, tin, tout, state, id);
    return { ok: true };
  }

  // ---- 封面：cost 是先扣的整張上限，used 是到目前為止問 AI 花的 ----

  /** 主機要為這張封面問一次 AI。先記最貴的，超過這張的上限就不准問。 */
  coverAsk({ id, worst }, now) {
    this.sweep(now);
    const j = this.one("SELECT cost, used FROM jobs WHERE id = ? AND purpose = 'cover' AND ended IS NULL", id);
    if (!j) return { code: "gone" };
    if (Number(j.used) + worst > Number(j.cost)) return { code: "short" };
    this.run("UPDATE jobs SET used = used + ? WHERE id = ?", worst, id);
    return { ok: true };
  }

  /** 問完了，把多記的退掉。 */
  coverPaid({ id, back }) {
    this.run("UPDATE jobs SET used = used - ? WHERE id = ? AND purpose = 'cover' AND ended IS NULL", back, id);
    return { ok: true };
  }

  /** 做完了，照問 AI 花的結。編號是主機說的，所以再對一次：只能是這個人自己的封面。 */
  coverDone({ id, who, state }, now) {
    this.run("UPDATE jobs SET ended = ?, cost = used, state = ? WHERE id = ? AND who = ? AND purpose = 'cover' AND ended IS NULL", now, state, id, who);
    return { ok: true };
  }

  /** 對方中途關掉、沒來問結果的封面，也照實際花的結。 */
  sweep(now) {
    this.run("UPDATE jobs SET ended = ?, cost = used, state = 'late' WHERE purpose = 'cover' AND ended IS NULL AND at < ?", now, now - COVER_LATE);
  }
}
