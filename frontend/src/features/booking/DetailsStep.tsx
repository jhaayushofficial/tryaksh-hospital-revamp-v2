import { useEffect, useRef, useState } from "react";
import {
  RecaptchaVerifier,
  signInWithPhoneNumber,
  type ConfirmationResult,
} from "firebase/auth";
import { getFirebaseAuth } from "../../lib/firebase";
import * as api from "../../lib/api";
import { ApiError } from "../../lib/http";
import { logger, report } from "../../lib/logger";
import type { Doctor } from "../../lib/types";
import { Alert, Button, Field } from "../../components/ui";

const PHONE_DIGITS = 10;
const CODE_DIGITS = 6;
const VERIFIED_CACHE_KEY = "tryaksh_verified_phone_v1";
const VERIFIED_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface CachedVerification {
  phone: string;
  token: string;
  savedAt: number;
}

function toE164(phone: string): string {
  return phone.startsWith("+") ? phone : `+91${phone}`;
}

function loadCachedVerification(): CachedVerification | null {
  try {
    const raw = localStorage.getItem(VERIFIED_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedVerification>;
    if (!parsed.phone || !parsed.token || !parsed.savedAt) return null;
    // Drop entries older than 30 days locally; the backend also enforces expiry.
    if (Date.now() - parsed.savedAt > VERIFIED_CACHE_TTL_MS) {
      localStorage.removeItem(VERIFIED_CACHE_KEY);
      return null;
    }
    return parsed as CachedVerification;
  } catch {
    return null;
  }
}

function saveCachedVerification(phone: string, token: string): void {
  try {
    const entry: CachedVerification = { phone, token, savedAt: Date.now() };
    localStorage.setItem(VERIFIED_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore storage errors (e.g. private browsing restrictions).
  }
}

function clearCachedVerification(): void {
  try {
    localStorage.removeItem(VERIFIED_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

interface DetailsStepProps {
  doctor: Doctor;
  clinicId: string;
  date: string;
  slotStart: string;
  slotEnd: string;
  onBooked: (reference: string) => void;
}

/**
 * Name, number, code, booked.
 *
 * The number is verified through Firebase phone auth; the resulting ID token
 * is exchanged for a Tryaksh session token, which is what actually authorises
 * the booking. The patient never sees that two systems are involved.
 */
export function DetailsStep({
  doctor,
  clinicId,
  date,
  slotStart,
  slotEnd,
  onBooked,
}: DetailsStepProps) {
  const [cached, setCached] = useState<CachedVerification | null>(() => loadCachedVerification());
  const [name, setName] = useState("");
  const [phone, setPhone] = useState(() =>
    cached?.phone.startsWith("+91") ? cached.phone.slice(3, 3 + PHONE_DIGITS) : "",
  );
  const [code, setCode] = useState("");
  const [awaitingCode, setAwaitingCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const confirmationRef = useRef<ConfirmationResult | null>(null);
  const verifierRef = useRef<RecaptchaVerifier | null>(null);

  const hasCachedToken = Boolean(
    cached && phone.length === PHONE_DIGITS && toE164(phone) === cached.phone,
  );

  // The verifier attaches itself to a DOM node, so it is created after mount
  // and torn down with the step rather than left on `window`. Firebase
  // initialization can fail (bad config); that surfaces as the same on-screen
  // error a failed send would, rather than crashing the step.
  useEffect(() => {
    try {
      verifierRef.current = new RecaptchaVerifier(getFirebaseAuth(), "recaptcha-container", {
        size: "invisible",
      });
    } catch (cause) {
      setError(report("failed to set up phone verification", cause, { doctorId: doctor.id }));
    }

    return () => {
      verifierRef.current?.clear();
      verifierRef.current = null;
    };
  }, [doctor.id]);

  const submitBooking = async (token: string) => {
    const appointment = await api.bookAppointment(
      {
        doctor_id: doctor.id,
        clinic_id: clinicId,
        appointment_date: date,
        start_time: slotStart,
        end_time: slotEnd,
        patient_name: name.trim(),
        patient_phone: phone,
        // Keyed to the slot, so a double tap or a retry cannot produce two
        // appointments for the same person at the same time.
        idempotency_key: `${phone}-${date}-${slotStart}`,
      },
      token,
    );

    logger.info("appointment booked", { reference: appointment.reference, date });
    onBooked(appointment.reference);
  };

  const sendCode = async () => {
    setError("");
    setBusy(true);
    try {
      const verifier = verifierRef.current;
      if (!verifier) throw new Error("Verification isn't ready yet. Reload the page.");

      confirmationRef.current = await signInWithPhoneNumber(
        getFirebaseAuth(),
        toE164(phone),
        verifier,
      );

      logger.info("verification code sent", { doctorId: doctor.id, date });
      setAwaitingCode(true);
    } catch (cause) {
      setError(report("failed to send verification code", cause, { date }));
    } finally {
      setBusy(false);
    }
  };

  const bookWithCachedToken = async () => {
    if (!cached) return;
    setError("");
    setBusy(true);
    try {
      await submitBooking(cached.token);
    } catch (cause) {
      // Token expired or cleared on the server — drop cache and fall back to OTP.
      if (cause instanceof ApiError && cause.status === 401) {
        clearCachedVerification();
        setCached(null);
        await sendCode();
        return;
      }
      setError(report("failed to confirm booking", cause, { date, slotStart }));
    } finally {
      setBusy(false);
    }
  };

  const confirmAndBook = async () => {
    setError("");
    setBusy(true);
    try {
      const confirmation = confirmationRef.current;
      if (!confirmation) throw new Error("That code has expired. Request a new one.");

      const credential = await confirmation.confirm(code);
      const idToken = await credential.user.getIdToken();
      const { token, phone: verifiedPhone } = await api.firebaseLogin(idToken);

      // Remember this verified number for 30 days so repeat bookings skip OTP.
      saveCachedVerification(verifiedPhone, token);
      setCached({ phone: verifiedPhone, token, savedAt: Date.now() });

      await submitBooking(token);
    } catch (cause) {
      setError(report("failed to confirm booking", cause, { date, slotStart }));
    } finally {
      setBusy(false);
    }
  };

  if (!awaitingCode) {
    return (
      <>
        {error && <Alert>{error}</Alert>}

        <Field
          label="Full name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="e.g. Ritu Kumari"
          autoComplete="name"
        />
        <Field
          label="Mobile number"
          type="tel"
          inputMode="numeric"
          value={phone}
          onChange={(event) => setPhone(event.target.value.replace(/\D/g, "").slice(0, PHONE_DIGITS))}
          placeholder="10-digit number"
          autoComplete="tel-national"
          hint={
            hasCachedToken
              ? "This number is already verified on this device."
              : "We send a one-time code to this number to confirm the booking."
          }
          className="tabular"
        />

        <div id="recaptcha-container" />

        <Button
          block
          loading={busy}
          disabled={!name.trim() || phone.length < PHONE_DIGITS}
          onClick={hasCachedToken ? bookWithCachedToken : sendCode}
        >
          {hasCachedToken ? "Confirm appointment" : "Send verification code"}
        </Button>
      </>
    );
  }

  return (
    <>
      {error && <Alert>{error}</Alert>}

      <p className="mb-4 text-sm text-ink-soft">
        Enter the {CODE_DIGITS}-digit code sent to{" "}
        <span className="tabular font-medium text-navy">+91 {phone}</span>.
      </p>

      <Field
        label="Verification code"
        inputMode="numeric"
        value={code}
        onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, CODE_DIGITS))}
        placeholder="000000"
        autoComplete="one-time-code"
        maxLength={CODE_DIGITS}
        className="tabular text-center text-lg tracking-[0.3em]"
      />

      <Button block loading={busy} disabled={code.length < CODE_DIGITS} onClick={confirmAndBook}>
        Confirm appointment
      </Button>

      <button
        onClick={() => {
          setAwaitingCode(false);
          setCode("");
          setError("");
        }}
        className="mt-4 w-full rounded text-xs text-ink-mute transition-colors hover:text-navy"
      >
        Wrong number? Go back and change it
      </button>
    </>
  );
}
