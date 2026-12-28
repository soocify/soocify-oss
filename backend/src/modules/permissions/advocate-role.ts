/**
 * The built-in role for employees who only reshare company posts.
 *
 * It holds nothing but `advocacy:share`, so the person sees the Advocacy page and their
 * own settings and nothing of the workspace's content, analytics or inbox. Members
 * holding it take no seat on the plan: they use almost nothing, and charging for them
 * would stop anyone adding the whole company.
 */
export const ADVOCATE_ROLE_SLUG = 'advocate';

/** The complete grant list for the Advocate role, as `resource:action`. */
export const ADVOCATE_ROLE_GRANTS = ['advocacy:share'];
