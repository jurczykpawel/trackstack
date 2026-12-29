export interface Gateway {
  zone: string;
  path: `/${string}/`;
  origin: `${string}.fps.goog`;
}

// The sites share these domains with logins and carts: only Google measurement cookies leave.
export const GOOGLE_COOKIE = /^(_ga(_[A-Z0-9]+)?|_gid|_gcl_[a-z]+|_gac_[\w-]+|FP[A-Z]+)=/;
