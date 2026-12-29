import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logger } from "../logger.js";
import type {
  LogEntry,
  ProtectionSettings,
  ProtectionStats,
  StoreSchema,
  ViolationType,
} from "./types.js";

const MAX_LOGS = 150;

export class Store {
  private readonly filePath: string;
  private data: StoreSchema;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(dataDir: string, defaultSettings: ProtectionSettings) {
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
    this.filePath = path.join(dataDir, "store.json");
    this.data = this.load(defaultSettings);
  }

  private createEmpty(defaultSettings: ProtectionSettings): StoreSchema {
    return {
      settings: {
        ...defaultSettings,
        linkWhitelist: [...defaultSettings.linkWhitelist],
        blockedWords: [...defaultSettings.blockedWords],
      },
      blacklist: [],
      whitelist: [],
      warnings: {},
      logs: [],
      stats: {
        totalChecked: 0,
        blockedCrash: 0,
        blockedSpam: 0,
        blockedCalls: 0,
        blockedLinks: 0,
        blockedForwards: 0,
        blockedWords: 0,
        blockedBlacklist: 0,
        startedAt: new Date().toISOString(),
      },
    };
  }

  private load(defaultSettings: ProtectionSettings): StoreSchema {
    if (!existsSync(this.filePath)) {
      return this.createEmpty(defaultSettings);
    }
    try {
      const raw = readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<StoreSchema>;
      return {
        settings: {
          ...defaultSettings,
          ...(parsed.settings ?? {}),
          linkWhitelist: parsed.settings?.linkWhitelist ?? [...defaultSettings.linkWhitelist],
          blockedWords: parsed.settings?.blockedWords ?? [...defaultSettings.blockedWords],
        },
        blacklist: Array.isArray(parsed.blacklist) ? parsed.blacklist : [],
        whitelist: Array.isArray(parsed.whitelist) ? parsed.whitelist : [],
        warnings: parsed.warnings ?? {},
        logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, MAX_LOGS) : [],
        stats: {
          totalChecked: parsed.stats?.totalChecked ?? 0,
          blockedCrash: parsed.stats?.blockedCrash ?? 0,
          blockedSpam: parsed.stats?.blockedSpam ?? 0,
          blockedCalls: parsed.stats?.blockedCalls ?? 0,
          blockedLinks: parsed.stats?.blockedLinks ?? 0,
          blockedForwards: parsed.stats?.blockedForwards ?? 0,
          blockedWords: parsed.stats?.blockedWords ?? 0,
          blockedBlacklist: parsed.stats?.blockedBlacklist ?? 0,
          startedAt: parsed.stats?.startedAt ?? new Date().toISOString(),
        },
      };
    } catch (err) {
      logger.error({ err }, "Failed to load store.json, starting fresh");
      return this.createEmpty(defaultSettings);
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 500);
  }

  public flushSync(): void {
    try {
      const tmp = `${this.filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
      renameSync(tmp, this.filePath);
    } catch (err) {
      logger.error({ err }, "Failed to persist store.json");
    }
  }

  public getSettings(): ProtectionSettings {
    return this.data.settings;
  }

  public updateSettings(patch: Partial<ProtectionSettings>): ProtectionSettings {
    this.data.settings = { ...this.data.settings, ...patch };
    this.scheduleSave();
    return this.data.settings;
  }

  public toggleSetting(
    key: "antiCrash" | "antiSpam" | "antiCall" | "antiLink" | "antiForward",
  ): boolean {
    const next = !this.data.settings[key];
    this.data.settings[key] = next;
    this.scheduleSave();
    return next;
  }

  private normalizeId(id: string): string {
    return id.trim().toLowerCase();
  }

  public isBlacklisted(userId: string): boolean {
    const target = this.normalizeId(userId);
    const digits = target.replace(/\D/g, "");
    return this.data.blacklist.some((entry) => {
      const norm = this.normalizeId(entry);
      return norm === target || (digits.length >= 6 && norm === digits);
    });
  }

  public addBlacklist(userId: string): boolean {
    const norm = this.normalizeId(userId);
    if (!norm || this.data.blacklist.includes(norm)) return false;
    this.data.blacklist.push(norm);
    this.scheduleSave();
    return true;
  }

  public removeBlacklist(userId: string): boolean {
    const norm = this.normalizeId(userId);
    const before = this.data.blacklist.length;
    this.data.blacklist = this.data.blacklist.filter((x) => x !== norm);
    if (this.data.blacklist.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  public isWhitelisted(userId: string): boolean {
    const target = this.normalizeId(userId);
    const digits = target.replace(/\D/g, "");
    return this.data.whitelist.some((entry) => {
      const norm = this.normalizeId(entry);
      return norm === target || (digits.length >= 6 && norm === digits);
    });
  }

  public addWhitelist(userId: string): boolean {
    const norm = this.normalizeId(userId);
    if (!norm || this.data.whitelist.includes(norm)) return false;
    this.data.whitelist.push(norm);
    this.scheduleSave();
    return true;
  }

  public removeWhitelist(userId: string): boolean {
    const norm = this.normalizeId(userId);
    const before = this.data.whitelist.length;
    this.data.whitelist = this.data.whitelist.filter((x) => x !== norm);
    if (this.data.whitelist.length !== before) {
      this.scheduleSave();
      return true;
    }
    return false;
  }

  public getLists(): { blacklist: string[]; whitelist: string[] } {
    return {
      blacklist: [...this.data.blacklist],
      whitelist: [...this.data.whitelist],
    };
  }

  public addWarning(userKey: string): number {
    const next = (this.data.warnings[userKey] ?? 0) + 1;
    this.data.warnings[userKey] = next;
    this.scheduleSave();
    return next;
  }

  public clearWarnings(userKey: string): void {
    if (this.data.warnings[userKey] !== undefined) {
      delete this.data.warnings[userKey];
      this.scheduleSave();
    }
  }

  public incrementChecked(): void {
    this.data.stats.totalChecked += 1;
    this.scheduleSave();
  }

  public recordViolation(type: ViolationType): void {
    switch (type) {
      case "crash":
        this.data.stats.blockedCrash += 1;
        break;
      case "spam":
        this.data.stats.blockedSpam += 1;
        break;
      case "call":
        this.data.stats.blockedCalls += 1;
        break;
      case "link":
        this.data.stats.blockedLinks += 1;
        break;
      case "forward":
        this.data.stats.blockedForwards += 1;
        break;
      case "blocked_word":
        this.data.stats.blockedWords += 1;
        break;
      case "blacklist":
        this.data.stats.blockedBlacklist += 1;
        break;
    }
    this.scheduleSave();
  }

  public addLog(entry: Omit<LogEntry, "id" | "timestamp">): LogEntry {
    const full: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.data.logs.unshift(full);
    if (this.data.logs.length > MAX_LOGS) {
      this.data.logs.length = MAX_LOGS;
    }
    this.scheduleSave();
    return full;
  }

  public getLogs(limit = 10): LogEntry[] {
    return this.data.logs.slice(0, Math.max(1, limit));
  }

  public getStats(): ProtectionStats {
    return { ...this.data.stats };
  }
}
