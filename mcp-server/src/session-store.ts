export interface UserSessionData {
  token: string;
  user: {
    id: number;
    fullName: string;
    email: string;
    role: string;
  };
  lastHoldToken?: string;
  lastHoldExpiresAt?: number;
  updatedAt: number;
}

class SessionStore {
  private sessions = new Map<string, UserSessionData>();
  private defaultAuthSession: UserSessionData | null = null;

  private buildSessionData(data: { token: string; user: any; lastHoldToken?: string }): UserSessionData {
    return {
      token: data.token,
      user: {
        id: data.user.id,
        fullName: data.user.fullName || data.user.name || "User",
        email: data.user.email,
        role: data.user.role || "USER",
      },
      lastHoldToken: data.lastHoldToken,
      updatedAt: Date.now(),
    };
  }

  /** Get auth data for a given session, falling back only to env-configured default auth */
  get(sessionId?: string): UserSessionData | null {
    if (sessionId && this.sessions.has(sessionId)) {
      return this.sessions.get(sessionId)!;
    }
    return this.defaultAuthSession;
  }

  /** Set env-configured default auth data (never overwritten by per-session logins) */
  setDefaultAuth(data: { token: string; user: any }): void {
    this.defaultAuthSession = this.buildSessionData(data);
    console.log(
      `[AUTH] Default auth configured for ${this.defaultAuthSession.user.email} (token length: ${this.defaultAuthSession.token.length})`
    );
  }

  /** Set auth data for a specific session */
  set(sessionId: string | undefined, data: { token: string; user: any; lastHoldToken?: string }): void {
    const key = sessionId || "default";
    const existing = this.sessions.get(key);
    const sessionData = this.buildSessionData({
      ...data,
      lastHoldToken: data.lastHoldToken ?? existing?.lastHoldToken,
    });
    if (existing?.lastHoldExpiresAt && !data.lastHoldToken) {
      sessionData.lastHoldExpiresAt = existing.lastHoldExpiresAt;
    }

    this.sessions.set(key, sessionData);
    console.log(
      `[AUTH] Session ${key} activated for ${sessionData.user.email} (token length: ${sessionData.token.length})`
    );
  }

  /** Store a temporary seat hold token scoped strictly to this session */
  setHoldToken(sessionId: string | undefined, holdToken: string, ttlSeconds: number = 300): void {
    const key = sessionId || "default";
    const expiresAt = Date.now() + ttlSeconds * 1000;
    const existing = this.sessions.get(key);

    if (existing) {
      existing.lastHoldToken = holdToken;
      existing.lastHoldExpiresAt = expiresAt;
      existing.updatedAt = Date.now();
      return;
    }

    if (this.defaultAuthSession) {
      this.sessions.set(key, {
        ...this.defaultAuthSession,
        user: { ...this.defaultAuthSession.user },
        lastHoldToken: holdToken,
        lastHoldExpiresAt: expiresAt,
        updatedAt: Date.now(),
      });
      return;
    }

    this.sessions.set(key, {
      token: "",
      user: { id: 0, fullName: "Guest", email: "", role: "USER" },
      lastHoldToken: holdToken,
      lastHoldExpiresAt: expiresAt,
      updatedAt: Date.now(),
    });
  }

  /** Clear the temporary seat hold token for this session */
  clearHoldToken(sessionId?: string): void {
    const key = sessionId || "default";
    const existing = this.sessions.get(key);
    if (existing) {
      delete existing.lastHoldToken;
      delete existing.lastHoldExpiresAt;
      existing.updatedAt = Date.now();
    }
  }

  /** Explicit user logout or session teardown */
  logout(sessionId?: string): void {
    const key = sessionId || "default";
    if (this.sessions.delete(key)) {
      console.log(`[AUTH] Session ${key} cleared.`);
    }
  }

  /** Compatibility clear method */
  clear(sessionId?: string): void {
    this.logout(sessionId);
  }

  /** Count of sessions with active per-session state */
  get size(): number {
    return this.sessions.size;
  }

  /** Returns Authorization header if logged in */
  getAuthHeader(sessionId?: string): Record<string, string> {
    const session = this.get(sessionId);
    if (session && session.token) {
      return { Authorization: `Bearer ${session.token}` };
    }
    return {};
  }

  /** Check if session is logged in */
  isAuthenticated(sessionId?: string): boolean {
    const session = this.get(sessionId);
    return Boolean(session && session.token);
  }
}

export const sessionStore = new SessionStore();
