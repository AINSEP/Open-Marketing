import { paidSendingAllowanceSuite } from "@open-marketing/safety/testing";

paidSendingAllowanceSuite({ adapter: "memory" });
paidSendingAllowanceSuite({ adapter: "sql" });
