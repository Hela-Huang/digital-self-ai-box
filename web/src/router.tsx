import { Navigate, Outlet, createBrowserRouter } from 'react-router';
import {
  AuthSessionBridge,
  GuestOnly,
  RequireAuth,
  RootRedirect,
  RouteErrorScreen,
} from './components/RouteGuards';
import { AdminGuestOnly, RequireAdmin } from './features/admin/AdminGuard';
import { AdminLayout } from './features/admin/AdminLayout';
import { AdminAnswersPage } from './features/admin/AdminAnswersPage';
import { AdminInvitationsPage } from './features/admin/AdminInvitationsPage';
import { AdminLoginPage } from './features/admin/AdminLoginPage';
import { AdminLogsPage } from './features/admin/AdminLogsPage';
import { AdminQuestionsPage } from './features/admin/AdminQuestionsPage';
import { AdminUsersPage } from './features/admin/AdminUsersPage';
import { AppLayout } from './features/app/AppLayout';
import { LoginPage } from './features/auth/LoginPage';
import { RegisterPage } from './features/auth/RegisterPage';
import { InboxPage } from './features/inbox/InboxPage';
import { PersonaPage } from './features/persona/PersonaPage';
import { AskPage } from './features/public/AskPage';
import { PublicProfilePage } from './features/public/PublicProfilePage';

function RootLayout() {
  return (
    <>
      <AuthSessionBridge />
      <Outlet />
    </>
  );
}

export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    errorElement: <RouteErrorScreen />,
    children: [
      { index: true, element: <RootRedirect /> },
      {
        path: 'login',
        element: <GuestOnly />,
        children: [{ index: true, element: <LoginPage /> }],
      },
      {
        path: 'register',
        element: <GuestOnly />,
        children: [{ index: true, element: <RegisterPage /> }],
      },
      {
        path: 'u/:username',
        element: <PublicProfilePage />,
      },
      {
        path: 'u/:username/ask',
        element: <RequireAuth />,
        children: [{ index: true, element: <AskPage /> }],
      },
      {
        path: 'app',
        element: <RequireAuth />,
        children: [
          {
            element: <AppLayout />,
            children: [
              { index: true, element: <Navigate to="persona" replace /> },
              { path: 'persona', element: <PersonaPage /> },
              { path: 'inbox', element: <InboxPage /> },
            ],
          },
        ],
      },
      {
        path: 'admin',
        children: [
          {
            path: 'login',
            element: <AdminGuestOnly />,
            children: [{ index: true, element: <AdminLoginPage /> }],
          },
          {
            element: <RequireAdmin />,
            children: [
              {
                element: <AdminLayout />,
                children: [
                  { index: true, element: <Navigate to="users" replace /> },
                  { path: 'users', element: <AdminUsersPage /> },
                  { path: 'questions', element: <AdminQuestionsPage /> },
                  { path: 'answers', element: <AdminAnswersPage /> },
                  { path: 'invitations', element: <AdminInvitationsPage /> },
                  { path: 'logs', element: <AdminLogsPage /> },
                ],
              },
            ],
          },
        ],
      },
      { path: '*', element: <RootRedirect /> },
    ],
  },
]);
