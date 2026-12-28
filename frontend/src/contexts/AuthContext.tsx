// 'use client';

// import React, { createContext, useState, useEffect, useContext, ReactNode } from 'react';
// import { useRouter } from 'next/navigation';
// import api from '@/services/api';
// import {
//   saveSession,
//   getSession,
//   getUser as getStoredUser,
//   signOut as clearSession,
//   updateUser as updateStoredUser,
// } from '@/services/auth';
// import { User, LoginResponse, RegisterData } from '@/types/auth';

// interface AuthContextType {
//   user: User | null;
//   loading: boolean;
//   login: (email: string, password: string) => Promise<void>;
//   register: (data: RegisterData) => Promise<void>;
//   logout: () => Promise<void>;
//   updateUser: (user: User) => void;
// }

// const AuthContext = createContext<AuthContextType | undefined>(undefined);

// export function AuthProvider({ children }: { children: ReactNode }) {
//   const [user, setUser] = useState<User | null>(null);
//   const [loading, setLoading] = useState(true);
//   const router = useRouter();

//   useEffect(() => {
//     // Check if user is logged in on mount
//     const token = getSession();
//     const storedUser = getStoredUser();

//     if (token && storedUser) {
//       setUser(storedUser);
//       // Optionally verify token with backend
//       api.getMe()
//         .then(response => {
//           setUser(response.data);
//           updateStoredUser(response.data);
//         })
//         .catch(() => {
//           // Token is invalid
//           clearSession();
//           setUser(null);
//         });
//     }

//     setLoading(false);
//   }, []);

//   const login = async (email: string, password: string) => {
//     try {
//       const response = await api.login(email, password);
//       const data: LoginResponse = response.data;

//       saveSession(
//         { accessToken: data.accessToken, refreshToken: data.refreshToken },
//         data.user
//       );

//       setUser(data.user);
//       router.push('/dashboard');
//     } catch (error: any) {
//       throw new Error(error.response?.data?.message || 'Login failed');
//     }
//   };

//   const register = async (registerData: RegisterData) => {
//     try {
//       const response = await api.register(registerData);
//       const data: LoginResponse = response.data;

//       saveSession(
//         { accessToken: data.accessToken, refreshToken: data.refreshToken },
//         data.user
//       );

//       setUser(data.user);
//       router.push('/dashboard');
//     } catch (error: any) {
//       throw new Error(error.response?.data?.message || 'Registration failed');
//     }
//   };

//   const logout = async () => {
//     try {
//       await api.logout();
//     } catch (error) {
//       console.error('Logout error:', error);
//     } finally {
//       clearSession();
//       setUser(null);
//       router.push('/login');
//     }
//   };

//   const updateUser = (updatedUser: User) => {
//     setUser(updatedUser);
//     updateStoredUser(updatedUser);
//   };

//   return (
//     <AuthContext.Provider value={{ user, loading, login, register, logout, updateUser }}>
//       {children}
//     </AuthContext.Provider>
//   );
// }

// export function useAuth() {
//   const context = useContext(AuthContext);
//   if (context === undefined) {
//     throw new Error('useAuth must be used within an AuthProvider');
//   }
//   return context;
// }