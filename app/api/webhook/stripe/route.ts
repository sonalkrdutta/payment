import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { stripe } from "@/app/lib/stripe";
import { prisma } from "@/app/generated/prisma/client";
import type Stripe from "stripe";

export const runtime = "nodejs"; // REQUIRED for raw body

export async function POST(req: Request) {
  const body = await req.text(); // raw body for signature verification
  const signature = (await headers()).get("stripe-signature")!;

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err) {
    console.error("❌ Invalid signature:", err);
    return new NextResponse("Invalid signature", { status: 400 });
  }

  const eventId = event.id;
  const eventType = event.type;

  try {
    await prisma.$transaction(async (tx) => {
      // 🧠 1️⃣ Idempotency Check
      const existingEvent = await tx.webhookEvent.findUnique({
        where: {
          provider_eventId: {
            provider: "stripe",
            eventId,
          },
        },
      });

      if (existingEvent?.processed) {
        console.log("⚠️ Event already processed:", eventId);
        return;
      }

      const webhookEvent =
        existingEvent ??
        (await tx.webhookEvent.create({
          data: {
            provider: "stripe",
            eventId,
            type: eventType,
            payload: event as any,
          },
        }));

      // 🎯 2️⃣ Handle event types

      switch (eventType) {
        case "payment_intent.succeeded": {
          const paymentIntent = event.data.object as Stripe.PaymentIntent;

          const bookingId = paymentIntent.metadata.bookingId;
          const providerPaymentId = paymentIntent.id;

          const payment = await tx.payment.findUnique({
            where: { providerPaymentId },
          });

          if (!payment) throw new Error("Payment not found");

          // prevent downgrade
          if (payment.status !== "SUCCEEDED") {
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: "SUCCEEDED" },
            });

            await tx.booking.update({
              where: { id: bookingId },
              data: { status: "CONFIRMED" },
            });
          }

          break;
        }

        case "payment_intent.payment_failed": {
          const paymentIntent = event.data.object as Stripe.PaymentIntent;

          const providerPaymentId = paymentIntent.id;

          await tx.payment.update({
            where: { providerPaymentId },
            data: { status: "FAILED" },
          });

          break;
        }

        case "charge.refunded": {
          const charge = event.data.object as Stripe.Charge;

          await tx.payment.update({
            where: { providerPaymentId: charge.payment_intent as string },
            data: { status: "REFUNDED" },
          });

          break;
        }

        default:
          console.log(`Unhandled event: ${eventType}`);
      }

      // ✅ 3️⃣ Mark event processed
      await tx.webhookEvent.update({
        where: { id: webhookEvent.id },
        data: {
          processed: true,
          processedAt: new Date(),
        },
      });
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("❌ Webhook processing failed:", err);

    // ❗ Do NOT mark processed → Stripe will retry
    return new NextResponse("Webhook Error", { status: 500 });
  }
}
