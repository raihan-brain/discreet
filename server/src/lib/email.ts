import { config } from "../config.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

// Pluggable outbound email. Only this interface couples the app to a transport,
// so an SES/Postmark/HTTP implementation is a drop-in replacement (cf. BlobStore).
export interface Emailer {
  send(msg: EmailMessage): Promise<void>;
}

/**
 * Dev/no-config transport: writes the message — including any link — to the
 * server log instead of sending it. Lets the whole invite flow be exercised
 * locally without a mail server.
 */
class LogEmailer implements Emailer {
  async send(msg: EmailMessage): Promise<void> {
    console.info(
      `[email:log] would send:\n---\nTo: ${msg.to}\nSubject: ${msg.subject}\n\n${msg.text}\n---`,
    );
  }
}

// Minimal shape of what we use from nodemailer, so this module type-checks and
// the LogEmailer path works even if the package is absent. Imported lazily.
interface Transport {
  sendMail(opts: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<unknown>;
}

class SmtpEmailer implements Emailer {
  private transport: Promise<Transport> | null = null;

  constructor(
    private readonly smtp: NonNullable<typeof config.email.smtp>,
    private readonly from: string,
  ) {}

  private getTransport(): Promise<Transport> {
    // Created once, lazily, so importing this module never requires nodemailer.
    this.transport ??= import("nodemailer").then((m) =>
      m.default.createTransport({
        host: this.smtp.host,
        port: this.smtp.port,
        secure: this.smtp.secure,
        auth: this.smtp.user ? { user: this.smtp.user, pass: this.smtp.pass } : undefined,
      }),
    );
    return this.transport;
  }

  async send(msg: EmailMessage): Promise<void> {
    const transport = await this.getTransport();
    await transport.sendMail({ from: this.from, ...msg });
  }
}

// Real SMTP when SMTP_HOST is set, otherwise the logging transport.
function createEmailer(): Emailer {
  if (config.email.smtp) {
    console.info(`email: using SMTP transport (${config.email.smtp.host})`);
    return new SmtpEmailer(config.email.smtp, config.email.from);
  }
  console.warn("email: SMTP_HOST unset — emails will be logged, not sent");
  return new LogEmailer();
}

export const emailer: Emailer = createEmailer();
