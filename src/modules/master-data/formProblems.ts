import { useEffect, useRef, type RefObject } from "react";
import { ApiError } from "../../lib/api-client";
import { focusFirstInvalid } from "../../components/ui/formLayout";
import { knownCodeText } from "../../lib/apiErrorText";

// What a master data form was refused for: a field with the server's code, or
// a message about the save as a whole (no field).
export type FormProblem = { field?: string; code?: string; message?: string };
export type ProblemWords = Record<string, readonly [english: string, chinese: string]>;

// The server names every field it refuses. Anything else (a lost connection, a
// change by someone else) is about the whole form, in the words of `whole`.
export function problemsOf(cause: unknown, whole: () => string): FormProblem[] {
  const fields = cause instanceof ApiError ? (cause.details as FormProblem[]).filter((row) => row.field).map((row) => ({ ...row, code: row.code || cause.code })) : [];
  return fields.length ? fields : [{ message: whole() }];
}

// A problem in the interface language: the form's own words for its code, then
// the shared ones. The server's English message is never shown as is.
export function problemText(problem: FormProblem, words: ProblemWords, language: string, fallback: string): string {
  const pair = problem.code ? words[problem.code] : undefined;
  if (pair) return pair[language === "en-US" ? 0 : 1];
  return knownCodeText(problem.code, language) || (problem.field ? fallback : problem.message || fallback);
}

// Focus moves to the first field with a message after a save, not while the
// person types (typing clears that field's message). Call the returned
// function when Save is clicked.
export function useRefusalFocus(form: RefObject<HTMLElement | null>, problems: FormProblem[]) {
  const tried = useRef(false);
  useEffect(() => {
    if (!tried.current || !problems.length) return;
    tried.current = false;
    if (problems.some((problem) => problem.field)) focusFirstInvalid(form.current);
  }, [problems, form]);
  return () => { tried.current = true; };
}
