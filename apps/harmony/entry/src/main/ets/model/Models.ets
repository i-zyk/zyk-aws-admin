export interface User {
  id: string;
  name: string;
  email: string;
}

export interface Session {
  user: User;
}

export interface DeveloperProfile {
  login: string;
  name: string | null;
  bio: string | null;
  company: string | null;
  avatarUrl: string;
  followers: number;
  publicRepos: number;
}

export interface DeveloperRecord extends DeveloperProfile {
  id: number;
  tags: string[];
  remark: string | null;
}

export interface LookupProfile extends DeveloperProfile {
  savedId: number | null;
}

export interface PersonalList {
  items: DeveloperRecord[];
  page: number;
  pageSize: number;
  total: number;
}

export interface SearchItem {
  githubId: number;
  login: string;
  avatarUrl: string;
}

export interface SearchResult {
  items: SearchItem[];
  page: number;
  hasMore: boolean;
}
