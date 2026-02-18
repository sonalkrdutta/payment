import { stripe } from "@/app/lib/stripe";
import { prisma } from "@/app/generated/prisma/client";
import { NextResponse } from "next/server";

export async function POST(
  req: Request,
  { params }: { params: { bookingId: string } }
) {
  const { bookingId } = params;

  try {
    const result = await prisma.$transaction(async (tx) => {
      // 🔒 Lock booking row
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: { payment: true },
      });

      if (!booking) throw new Error("Booking not found");

      if (booking.status === "CANCELLED") {
        return { message: "Already cancelled" };
      }

      if (!booking.payment) {
        throw new Error("Payment not found");
      }

      if (booking.payment.status !== "SUCCEEDED") {
        throw new Error("Only paid bookings can be cancelled");
      }

      // 🧠 Decide refund %
      let refundPercentage = 0;

      switch (booking.assignmentStatus) {
        case "NOT_ASSIGNED":
          refundPercentage = 100;
          break;

        case "ASSIGNED":
          refundPercentage = 50;
          break;

        case "IN_PROGRESS":
        case "COMPLETED":
          refundPercentage = 0;
          break;
      }

      const refundAmount =
        (booking.payment.amount * refundPercentage) / 100;

      let stripeRefund = null;

      // 💰 Create Stripe refund if applicable
      if (refundAmount > 0) {
        stripeRefund = await stripe.refunds.create({
          payment_intent: booking.payment.providerPaymentId,
          amount: refundAmount,
        });
      }

      // 🧾 Create refund record
      if (refundAmount > 0) {
        await tx.refund.create({
          data: {
            paymentId: booking.payment.id,
            amount: refundAmount,
            providerRefundId: stripeRefund?.id,
            status: "SUCCEEDED",
          },
        });
      }

      // 📦 Update booking
      await tx.booking.update({
        where: { id: bookingId },
        data: {
          status: "CANCELLED",
          cancelledAt: new Date(),
        },
      });

      return {
        refundAmount,
        refundPercentage,
      };
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error(err);
    return new NextResponse(err.message, { status: 400 });
  }
}
