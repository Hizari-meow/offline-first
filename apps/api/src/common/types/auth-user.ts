export interface AuthUser {
  userId: string;
  email: string;
}

export interface RequestWithUser {
  headers: {
    authorization?: string;
  };
  user?: AuthUser;
}
