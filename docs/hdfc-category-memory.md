# HDFC statement category memory

This guide is the policy for HDFC narration-to-category suggestions in the bank statement importer. The importer applies only the safe suggestion rules below; ambiguous narrations stay uncategorized for the user to review. It extracts readable merchant/counterparty text while ignoring masked UPI IDs, bank codes, reference numbers, and generic endings such as `PAYMENT FROM PHONE`.

The import pipeline is designed around bank-specific statement adapters and shared transaction normalization, merchant grouping, and user-learned category rules. Learned choices are scoped to the bank and can be added to a new bank adapter when its real statement layout and narration examples have been reviewed.

## Safe automatic suggestions

Apply these only when the narration clearly contains the merchant or payment type shown. Keep the original narration in the transaction note.

| Narration / merchant clues | Suggested category | Examples seen in the statement |
| --- | --- | --- |
| `ZOMATO`, `SWIGGY`, restaurants, cafes, tea shops, chicken shops, pizza, burger, sweets, hotels, dining | Food & Dining | Zomato, Mathili Chicken, Chettinad Soup Shop, Pizza Hut, Burger King |
| Hospitals, clinics, pharmacies, medical merchants | Health | GDM Hospital, N V Hospital, Apollo Pharmacy |
| Fuel station names or `FUEL`, `PETROL`, `HPCL`, `IOCL` | Fuel | Sowdambiga Fuels, Sakthi Fuels |
| Milk parlours, grocery stores, supermarkets, fresh food shops | Groceries | Nandini Milk Parlour, KPN Farm Fresh |
| `NETFLIX`, `SPOTIFY`, `GOOGLE PLAY`, other known recurring digital subscriptions | Subscriptions | Netflix, Google AutoPay |
| `POLICYBAZAAR` or clearly identified insurance premium | Insurance | PolicyBazaar Insurance |
| `EMI`, a known loan lender mandate, or a known loan repayment | Personal Loan | EMI debit, Capfloat mandate debit |
| `ATW` / `ATM` cash withdrawal | Cash Withdrawal | HDFC `ATW-...` entries |
| Known gaming / cinema / ticket merchant | Entertainment | London PlayStation card payment |

The importer should leave the category blank when a rule does not match. Do not force every transaction into a category just to eliminate “Uncategorized.”

## Require review before categorizing

| Narration pattern | Review guidance |
| --- | --- |
| UPI / IMPS / NEFT to a person's name | Leave uncategorized until the purpose is known. It could be family support, a shared bill, a loan repayment, a gift, or a transfer. |
| UPI / IMPS / NEFT received from a person | Do not assume salary or income purpose. Use Gifts, Credit Received, Refunds, or another income category only when the reason is known. |
| ATM withdrawal | Use Cash Withdrawal if recording the withdrawal as an expense. If tracking cash as an account, record it as a transfer to Cash instead, then categorize the later cash purchases. |
| `RD INSTALLMENT` / recurring deposit debit | Treat as a savings deposit, not ordinary spending. Prefer the app's deposit / savings workflow so net worth is not reduced as if it were consumed. |
| `CAPFLOAT` credit / NEFT received | Review the context. It can be a refund, loan disbursal, or another credit; do not infer from the lender name alone. |
| Generic `POS`, `IMPS P2P`, government payment, or bank charge | Review the merchant / reference and purpose before assigning a category. |

## Grouping for review

For rows with no safe automatic suggestion, group transactions by the readable merchant or counterparty part of the narration. Apply a category to the whole group only after confirming the purpose. Keep different counterparties in separate groups, even when they share the same UPI channel.

## App categories

Prefer the user's existing category names. Common categories in this app include Food & Dining, Groceries, Health, Fuel, Subscriptions, Entertainment, Insurance, Personal Loan, Cash Withdrawal, Bills & Utilities, and Parents Maintenance. If an appropriate category does not exist, let the user choose or create it during the import review.

`Parents Maintenance` should be assigned only to a confirmed payment supporting parents. A family member's name in a UPI narration is not sufficient evidence by itself.
