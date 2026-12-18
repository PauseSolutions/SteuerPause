import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit im Format HH:MM');
const toMin = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));

/** Standardtag: Beginn, Ende und (optional) eine Pause – für die Schnellwahl beim Zeit erfassen */
export const dayTemplateBody = z
  .object({ start: hhmm, end: hhmm, breakAt: z.string().max(5).default(''), breakMin: z.number().int().min(0).max(240).default(0) })
  .superRefine((v, ctx) => {
    if (toMin(v.end) <= toMin(v.start)) ctx.addIssue({ code: 'custom', message: 'Das Ende muss nach dem Beginn liegen', path: ['end'] });
    if (v.breakMin > 0) {
      if (!hhmm.safeParse(v.breakAt).success) ctx.addIssue({ code: 'custom', message: 'Bitte angeben, wann die Pause beginnt', path: ['breakAt'] });
      else if (toMin(v.breakAt) <= toMin(v.start) || toMin(v.breakAt) + v.breakMin >= toMin(v.end)) ctx.addIssue({ code: 'custom', message: 'Die Pause muss zwischen Beginn und Ende liegen', path: ['breakAt'] });
    }
  });
