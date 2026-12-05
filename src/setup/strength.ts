// The master password's strength meter: the level is the estimator's score (zxcvbn's guess estimation, in the core: the same the
// generator's meter and the logins' weak report use), and the app's rule of twelve characters stays a separate rule on top of it.
import { useEffect, useState } from 'preact/hooks'
import { ask } from './send'

export const minLength = 12

/** The score from which a password is not weak: below it the report names a login's password weak, and a new master password is refused. */
export const minScore = 3

export function longEnough(password: string): boolean {
  return [...password].length >= minLength
}

/** The five bars lit for a score 0 to 4 (a typed password lights at least one; nothing typed lights none). */
export function bars(password: string, score: number | undefined): number {
  if (password === '' || score === undefined) return 0
  return Math.max(0, Math.min(4, score)) + 1
}

/** Twelve characters or more, a score that is not weak, and the two typed alike. */
export function canMakeVault(
  password: string,
  confirm: string,
  score: number | undefined,
): boolean {
  return (
    longEnough(password) &&
    score !== undefined &&
    score >= minScore &&
    confirm.length > 0 &&
    password === confirm
  )
}

/**
 * The estimator's score for [password], asked of the core through the background a moment after the typing pauses; undefined while
 * it is being asked (and for a password the core could not score), 0 for nothing typed.
 */
export function useStrength(password: string): number | undefined {
  const [held, setHeld] = useState<{ password: string; score: number } | undefined>()
  useEffect(() => {
    if (password === '') return
    let current = true
    const timer = setTimeout(() => {
      ask('passwordStrength', { password }).then(
        (answer) => {
          if (current) setHeld({ password, score: answer.score })
        },
        () => {
          if (current) setHeld(undefined)
        },
      )
    }, 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [password])
  if (password === '') return 0
  // An answer for an earlier password is not this one's
  return held?.password === password ? held.score : undefined
}
