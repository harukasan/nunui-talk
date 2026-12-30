import type { ZodType } from "zod";
import { error, parseJson } from "../http";

// Ends an action with an error response, from any depth of it.
class Halt extends Error {
  constructor(readonly response: Response) {
    super(`halted with ${response.status}`);
  }
}

// A controller of the dashboard: one is made for each request, and each public
// method is an action. An action reads the request, asks the models, and
// answers; what the models do is not written here.
export abstract class DashboardController {
  constructor(
    protected readonly request: Request,
    protected readonly env: Env,
  ) {}

  protected query(name: string): string | null {
    return new URL(this.request.url).searchParams.get(name);
  }

  // The id of the event in ?before=, or null to start from the newest.
  protected before(): number | null {
    const before = this.query("before");
    if (before !== null && !/^\d+$/.test(before)) this.fail(400, "before must be an event id");
    return before === null ? null : Number(before);
  }

  // The JSON body as the schema takes it, or an error response.
  protected async body<T>(schema: ZodType<T>): Promise<T> {
    const body = await parseJson(this.request, schema);
    if (body instanceof Response) throw new Halt(body);
    return body;
  }

  // Only the page sends the header, which a form or a link on another site
  // cannot. `value` is what the page says in it.
  protected requirePage(value: string): void {
    if (this.request.headers.get("x-nui-dashboard") !== value) this.fail(400, `x-nui-dashboard: ${value} is required`);
  }

  protected fail(status: number, message: string): never {
    throw new Halt(error(status, message));
  }

  // What a model gave, or 404 without it.
  protected found<T>(model: T | null | undefined, message: string): T {
    return model ?? this.fail(404, message);
  }

  protected html(page: string): Response {
    return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
}

export type DashboardRoute = (request: Request, env: Env) => Promise<Response> | Response;

// The route to an action of a controller.
export function to<A extends string>(
  Controller: new (request: Request, env: Env) => Record<A, () => Promise<Response> | Response>,
  action: A,
): DashboardRoute {
  return async (request, env) => {
    try {
      return await new Controller(request, env)[action]();
    } catch (e) {
      if (e instanceof Halt) return e.response;
      throw e;
    }
  };
}
