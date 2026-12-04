import { ApiError, request } from "../../lib/http";
import type {
  Appointment,
  AppointmentStatus,
  Clinic,
  Doctor,
  DoctorClinic,
  WeeklySchedule,
} from "../../lib/types";

/**
 * Admin endpoints.
 *
 * The session token is kept in localStorage because the admin panel is a
 * separate origin from the API in development, where the HttpOnly cookie the
 * backend also sets is not sent.
 */
const TOKEN_KEY = "admin_token";

let unauthorizedHandler: (() => void) | null = null;

/** Registers a callback invoked whenever an admin API call returns 401. */
export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function logout(): void {
  localStorage.removeItem(TOKEN_KEY);
}

async function adminRequest<T>(path: string, options: Parameters<typeof request>[1] = {}) {
  try {
    return await request<T>(`/admin${path}`, { ...options, token: getToken() });
  } catch (cause) {
    // Drop expired or invalid tokens so the user returns to the login form.
    if (cause instanceof ApiError && cause.status === 401) {
      logout();
      unauthorizedHandler?.();
    }
    throw cause;
  }
}

export async function login(password: string): Promise<void> {
  const { token } = await request<{ token: string }>("/admin/login", { body: { password } });
  localStorage.setItem(TOKEN_KEY, token);
}

export function fetchAllDoctors() {
  return adminRequest<Doctor[]>("/doctors");
}

export function createDoctor(doctor: Partial<Doctor>) {
  return adminRequest<Doctor>("/doctors", { body: doctor });
}

export function updateDoctor(id: string, doctor: Partial<Doctor>) {
  return adminRequest<Doctor>(`/doctors/${id}`, { method: "PUT", body: doctor });
}

export function deleteDoctor(id: string) {
  return adminRequest<Doctor>(`/doctors/${id}`, { method: "DELETE" });
}

export function fetchAllClinics() {
  return adminRequest<Clinic[]>("/clinics");
}

export function createClinic(clinic: Partial<Clinic>) {
  return adminRequest<Clinic>("/clinics", { body: clinic });
}

export function updateClinic(id: string, clinic: Partial<Clinic>) {
  return adminRequest<Clinic>(`/clinics/${id}`, { method: "PUT", body: clinic });
}

export function deleteClinic(id: string) {
  return adminRequest<Clinic>(`/clinics/${id}`, { method: "DELETE" });
}

export function fetchAppointments(filters: Record<string, string> = {}) {
  const query = new URLSearchParams(filters).toString();
  return adminRequest<Appointment[]>(`/appointments${query ? `?${query}` : ""}`);
}

export function updateAppointmentStatus(
  id: string,
  status: AppointmentStatus,
  reason?: string,
) {
  return adminRequest<Appointment>(`/appointments/${id}/status`, {
    method: "PUT",
    body: { status, reason },
  });
}

export function fetchDoctorClinic(doctorId: string, clinicId: string) {
  return adminRequest<DoctorClinic>(`/doctor-clinics/${doctorId}/${clinicId}`);
}

export function updateDoctorClinicHours(
  doctorId: string,
  clinicId: string,
  defaultHours: WeeklySchedule,
) {
  return adminRequest<DoctorClinic>(`/doctor-clinics/${doctorId}/${clinicId}`, {
    method: "PUT",
    body: { default_hours: defaultHours },
  });
}

export function bulkGenerateAvailability(
  doctorId: string,
  clinicId: string,
  from: string,
  to: string,
) {
  return adminRequest<{ created_blocks: number }>("/availability/bulk", {
    body: { doctor_id: doctorId, clinic_id: clinicId, from, to },
  });
}
