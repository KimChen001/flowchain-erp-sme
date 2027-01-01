import { supplierEmailDelivery } from '../domain/supplier-follow-up-email.mjs'
import { createOutboxMailer, defaultOutboxPath } from '../mail/outbox-mailer.mjs'

const fail = (status, code, message) => Object.assign(new Error(message), { status, code })

// The one way an email leaves for a supplier (a follow-up, a purchase order):
// through the server's mail provider, or to the local outbox file. Answers a
// function that sends, or throws when the server has no provider.
export function supplierEmailSender({ env = process.env, mailer = null } = {}) {
  const delivery = supplierEmailDelivery(env)
  const sender = delivery === 'outbox' ? createOutboxMailer({ path: defaultOutboxPath(env) }) : delivery === 'none' ? null : mailer
  if (!sender) throw fail(503, 'SUPPLIER_EMAIL_NO_PROVIDER', 'No mail provider is set up for this server.')
  return async (message) => {
    let result
    try {
      result = await sender.send(message)
    } catch (error) {
      // The provider's own status is about the server's account with it, never
      // this person's request: a 401 from it must not read as a signed-out user.
      throw Object.assign(fail(502, 'SUPPLIER_EMAIL_FAILED', 'The email could not be sent. Nothing was changed.'), { cause: error })
    }
    return { provider: result?.provider || delivery, messageId: result?.messageId || null }
  }
}
