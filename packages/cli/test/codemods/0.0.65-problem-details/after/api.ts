import type { components } from './.xoong/api';

export type Failure = components['schemas']['ProblemDetails'];
export type Same = components["schemas"]["ProblemDetails"];
// ErrorResponse of my own stays: type ErrorResponse = { text: string };
type ErrorResponse = { text: string };

export function fields(error: any) {
  return error.fields ?? {};
}
