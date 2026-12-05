# Negatives (batch 48): a variable bound to a non-framework
# constructor, and a plain value, stay REVIEW — the keep is
# constructor-based, not "any module-level variable".
plain = object()
x = 5
