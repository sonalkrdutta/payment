import { stripe } from "@/app/lib/stripe";
import { prisma } from "@/app/generated/prisma/client";
import { NextResponse } from "next/server";

export async function POST() {
  const booking = await prisma.booking.create({
    data: {
      userId: "USER_ID",
      status: "PENDING",
    },
  });

  const paymentIntent = await stripe.paymentIntents.create({
    amount: 50000,
    currency: "inr",
    metadata: {
      bookingId: booking.id,
    },
  });

  await prisma.payment.create({
    data: {
      bookingId: booking.id,
      provider: "stripe",
      providerPaymentId: paymentIntent.id,
      amount: 50000,
      currency: "INR",
      status: "PENDING",
    },
  });

  return NextResponse.json({
    clientSecret: paymentIntent.client_secret,
  });
}
