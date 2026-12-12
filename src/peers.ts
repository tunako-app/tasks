import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Apps, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';

export interface PeerReply<T = unknown> {
  status: number;
  body: T;
}

/**
 * Calls to the other apps, with the token of the person who acts (Tasks has no identity of its own: a task
 * created on somebody's behalf is created with their rights). An app that is not enabled is never called.
 * A network failure is a 503, never a silent fallback: the caller decides what an answer of 403 or 404 means.
 */
@Injectable()
export class Peers {
  constructor(
    private readonly apps: Apps,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  enabled = (app: string): boolean => this.apps.isEnabled(app);

  url = (app: string): string | undefined => (this.cfg.appUrls as Record<string, string>)[app];

  async call<T = unknown>(
    app: string,
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<PeerReply<T>> {
    const base = this.url(app);
    if (!base || !token) throw new ServiceUnavailableException(`${app} cannot be reached`);
    let res: Response;
    try {
      res = await fetch(`${base.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new ServiceUnavailableException(`${app} did not answer`);
    }
    const text = await res.text();
    const json = (res.headers.get('content-type') ?? '').includes('json') && text;
    return { status: res.status, body: (json ? JSON.parse(text) : text) as T };
  }
}
