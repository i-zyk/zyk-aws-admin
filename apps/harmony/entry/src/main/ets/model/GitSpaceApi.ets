import { http } from '@kit.NetworkKit';
import { DeveloperRecord, LookupProfile, PersonalList, SearchResult, Session, User } from './Models';
import { SessionStore } from './SessionStore';

export const GITSPACE_ORIGIN = 'https://admin.izyk.online';
const TIMEOUT_MS = 10000;
const SESSION_COOKIE = /(?:^|[\s,;])((?:__Secure-)?better-auth\.session_token=[^;,\s]*)/;

interface RpcResult<T> {
  data: T;
}

interface RpcResponse<T> {
  result: RpcResult<T>;
}

interface ApiMessage {
  message?: string;
  error?: ApiMessage;
  code?: string;
}

interface Credentials {
  email: string;
  password: string;
  name?: string;
}

interface ListInput {
  page: number;
  q: string;
}

interface UsernameInput {
  username: string;
}

interface RecordInput {
  id: number;
}

interface EditInput extends RecordInput {
  remark: string;
  tags: string[];
}

interface DeletionInput {
  password: string;
  userId: string;
}

export class GitSpaceApi {
  private cookie: string = '';
  private store: SessionStore = new SessionStore();

  hasSession(): boolean {
    return this.cookie.length > 0;
  }

  async restore(): Promise<User | null> {
    this.cookie = await this.store.read();
    if (!this.hasSession()) {
      return null;
    }
    const session = await this.request<Session | null>('/api/auth/get-session');
    if (!session) {
      await this.clearSession();
      return null;
    }
    return session.user;
  }

  async authenticate(email: string, password: string, name?: string): Promise<User> {
    const body: Credentials = { email, password, name };
    const route = name ? '/api/auth/sign-up/email' : '/api/auth/sign-in/email';
    const session = await this.request<Session>(route, body);
    if (!this.hasSession()) {
      throw new Error('服务未返回可用的登录会话，请重试。');
    }
    return session.user;
  }

  async signOut(): Promise<void> {
    await this.request<Object>('/api/auth/sign-out', JSON.parse('{}') as Object);
    await this.clearSession();
  }

  async deleteAccount(userId: string, password: string): Promise<void> {
    const input: DeletionInput = { userId, password };
    await this.request<Object>('/api/auth/delete-account', input);
    await this.clearSession();
  }

  async list(page: number, q: string): Promise<PersonalList> {
    const input: ListInput = { page, q };
    return this.query<PersonalList>('githubUser.list', input);
  }

  async lookup(username: string): Promise<LookupProfile> {
    const input: UsernameInput = { username };
    return this.query<LookupProfile>('githubUser.lookup', input);
  }

  async search(page: number, q: string): Promise<SearchResult> {
    const input: ListInput = { page, q };
    return this.query<SearchResult>('githubUser.search', input);
  }

  async record(id: number): Promise<DeveloperRecord> {
    const input: RecordInput = { id };
    return this.query<DeveloperRecord>('githubUser.byId', input);
  }

  async save(username: string): Promise<DeveloperRecord> {
    const input: UsernameInput = { username };
    return this.mutate<DeveloperRecord>('githubUser.create', input);
  }

  async edit(id: number, remark: string, tags: string[]): Promise<DeveloperRecord> {
    const input: EditInput = { id, remark, tags };
    return this.mutate<DeveloperRecord>('githubUser.update', input);
  }

  async sync(id: number): Promise<DeveloperRecord> {
    const input: RecordInput = { id };
    return this.mutate<DeveloperRecord>('githubUser.sync', input);
  }

  async remove(id: number): Promise<void> {
    const input: RecordInput = { id };
    await this.mutate<RecordInput>('githubUser.delete', input);
  }

  private async query<T>(procedure: string, input: Object): Promise<T> {
    const encoded = encodeURIComponent(JSON.stringify(input));
    const response = await this.request<RpcResponse<T>>(`/trpc/${procedure}?input=${encoded}`);
    return response.result.data;
  }

  private async mutate<T>(procedure: string, input: Object): Promise<T> {
    const response = await this.request<RpcResponse<T>>(`/trpc/${procedure}`, input);
    return response.result.data;
  }

  private async request<T>(path: string, body?: Object): Promise<T> {
    const request = http.createHttp();
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'Origin': GITSPACE_ORIGIN,
    };
    if (this.hasSession()) {
      headers['Cookie'] = this.cookie;
    }
    let response: http.HttpResponse;
    try {
      response = await request.request(GITSPACE_ORIGIN + path, {
        method: body ? http.RequestMethod.POST : http.RequestMethod.GET,
        extraData: body ? JSON.stringify(body) : undefined,
        header: headers,
        expectDataType: http.HttpDataType.STRING,
        connectTimeout: TIMEOUT_MS,
        readTimeout: TIMEOUT_MS,
        usingCache: false,
      });
    } catch {
      throw new Error('无法连接 GitSpace，请检查网络后重试。');
    } finally {
      request.destroy();
    }

    if (response.responseCode < 200 || response.responseCode >= 300) {
      if (response.responseCode === 401 && this.hasSession()) {
        await this.clearSession();
        throw new Error('登录已过期，请重新登录。');
      }
      throw new Error(this.errorMessage(response));
    }

    // Network Kit exposes the raw Set-Cookie headers separately from its cookie jar.
    const responseHeaders = response.header as Record<string, string | string[]>;
    const setCookie = responseHeaders['set-cookie'] ?? '';
    const cookie = SESSION_COOKIE.exec(typeof setCookie === 'string' ? setCookie : setCookie.join(', '))?.[1];
    if (cookie && cookie.length > cookie.indexOf('=') + 1 && cookie !== this.cookie) {
      await this.store.write(cookie);
      this.cookie = cookie;
    }
    return JSON.parse(response.result as string) as T;
  }

  private errorMessage(response: http.HttpResponse): string {
    if (response.responseCode === 429) {
      return '操作过于频繁，请稍后重试。';
    }
    try {
      const payload = JSON.parse(response.result as string) as ApiMessage;
      const code = payload.code ?? payload.error?.code;
      if (code === 'INVALID_EMAIL_OR_PASSWORD') {
        return '邮箱或密码不正确。';
      }
      return payload.message ?? payload.error?.message ?? '操作失败，请重试。';
    } catch {
      return '服务暂不可用，请稍后重试。';
    }
  }

  private async clearSession(): Promise<void> {
    this.cookie = '';
    await this.store.clear();
  }
}
