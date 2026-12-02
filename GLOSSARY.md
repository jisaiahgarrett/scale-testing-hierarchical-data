# Hierarchy scale testing

This project measures how importing, storing, and delivering hierarchical data performs as the hierarchy grows.

## Language

**Hierarchy**:
A collection of labeled nodes organized by parent-child relationships.

**Node path**:
The ordered labels from a top-level node through the node itself. A node's full path identifies it within a hierarchy.

**Implied ancestor**:
A node introduced by a descendant's path that has no workbook row describing it directly.

**Node description**:
The description supplied by a workbook row for the node at its deepest populated level. An implied ancestor has no description.

**Node count**:
The number of distinct nodes in a hierarchy, including implied ancestors.

**Full-hierarchy read**:
A read of every node in one hierarchy for display in the table.

**Read timing breakdown**:
Measurements of the work performed at different stages of a full-hierarchy read.

**Workbook import**:
The creation of a new stored hierarchy from a workbook.

**Crossover range**:
An interval of node counts bounded by measurements that favor different representations for the same workload and metric.
