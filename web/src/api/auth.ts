import { apiRequest } from './client';

export interface User {
  id: string;
  username: string;
  nickname: string;
  avatar: string | null;
  bio: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'restricted';
  created_at: string;
}

export interface RegisterPayload {
  username: string;
  password: string;
  invite_code: string;
  nickname?: string;
}

export interface LoginPayload {
  username: string;
  password: string;
}

interface UserEnvelope {
  user: User;
}

export async function register(payload: RegisterPayload): Promise<User> {
  const { user } = await apiRequest<UserEnvelope>('/auth/register', {
    method: 'POST',
    body: payload,
  });
  return user;
}

export async function login(payload: LoginPayload): Promise<User> {
  const { user } = await apiRequest<UserEnvelope>('/auth/login', {
    method: 'POST',
    body: payload,
  });
  return user;
}

export async function logout(): Promise<void> {
  await apiRequest<{ ok: true }>('/auth/logout', { method: 'POST' });
}

export async function fetchMe(): Promise<User> {
  const { user } = await apiRequest<UserEnvelope>('/users/me');
  return user;
}
