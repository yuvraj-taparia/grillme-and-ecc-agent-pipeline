const text = { type: 'string' };
const list = (items) => ({ type: 'array', items });
const oneOf = (...values) => ({ type: 'string', enum: values });
const object = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});

const severity = oneOf('high', 'medium', 'low');
const findings = object({ summary: text, findings: list(object({ severity, where: text, problem: text, fix: text })) });
const work = object({ summary: text, concerns: list(text) });

const design = object({ design: text, why: text });
const critique = object({
  verdict: text,
  problems: list(object({ plan: oneOf('business', 'architecture', 'data', 'experience', 'look', 'technical', 'tickets'), severity, problem: text, fix: text })),
});

const tried = object({
  opened: { type: 'boolean' },
  tried: list(text),
  bugs: list(object({ title: text, severity, shows_in_a_test: { type: 'boolean' }, steps: list(text), expected: text, actual: text })),
  scores: object({ works: { type: 'number' }, design: { type: 'number' }, polish: { type: 'number' } }),
  verdict: text,
});

const proved = object({
  opened: { type: 'boolean' },
  steps: list(object({ id: text, passed: { type: 'boolean' }, saw: text })),
  shows_in_a_test: { type: 'boolean' },
  verdict: text,
});

/** The shape each role has to answer in. */
export const schemas = {
  interviewer: object({ questions: list(object({ question: text, options: list(text), recommended: text, why: text })) }),
  decider: object({
    answers: list(object({ id: text, answer: text, why: text })),
    further: list(object({ question: text, answer: text, why: text })),
  }),
  scout: object({
    summary: text,
    competitors: list(object({ name: text, url: text, does_well: text, weak_spot: text })),
    now: list(object({ feature: text, why: text })),
    later: list(object({ feature: text, why: text })),
    could_not_confirm: list(text),
  }),
  strategist: object({ name: text, pitch: text, business: text, functional: text, main_job: list(object({ do: text, see: text })) }),
  architect: object({ architecture: text }),
  'data-architect': object({ data: text }),
  'ux-designer': object({ experience: text }),
  'ui-designer': object({ look: text }),
  'tech-lead': object({ technical: text }),
  planner: object({
    tickets: list(
      object({
        id: text,
        title: text,
        kind: oneOf('scaffold', 'feature', 'chore'),
        what: text,
        test_through: text,
        criteria: list(text),
        blocked_by: list(text),
        sensitive: { type: 'boolean' },
        main: { type: 'boolean' },
        parts: list(oneOf('frontend', 'backend')),
        touches: list(oneOf('interface', 'data')),
      }),
    ),
    needs_a_human: list(text),
  }),
  'backend-designer': design,
  'frontend-designer': design,
  builder: work,
  'backend-developer': work,
  'frontend-developer': work,
  debugger: object({ summary: text, root_cause: text, concerns: list(text) }),
  writer: work,
  reviewer: findings,
  'product-critic': critique,
  'technical-critic': critique,
  'test-engineer': findings,
  'docs-reviewer': findings,
  'failure-analyst': object({ cause: text, where: list(text), wrong: oneOf('code', 'test', 'design', 'surroundings'), next: text }),
  'interface-reviewer': findings,
  'data-reviewer': findings,
  security: findings,
  tester: tried,
  user: tried,
  prover: proved,
  'prover-cli': proved,
};
