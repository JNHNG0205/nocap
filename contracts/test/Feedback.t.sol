// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Governed} from "../src/governance/Governed.sol";
import {Feedback} from "../src/Feedback.sol";

/// TRD 3.6, 8, 9.2–9.3: governance overrides a job's feedback record. It never touches funds.
contract FeedbackTest is Test {
    event FeedbackOverridden(uint256 indexed jobId, uint8 outcome);

    address gov = makeAddr("gov");
    address next = makeAddr("next");
    address alice = makeAddr("alice");
    address escrow = makeAddr("escrow");
    Feedback f;

    function setUp() public {
        f = new Feedback(gov, escrow);
    }

    function test_constructorRejectsZeroGovernance() public {
        vm.expectRevert(Governed.ZeroGovernance.selector);
        new Feedback(address(0), escrow);
    }

    /// jobIds are only unique per Escrow: each Feedback is bound to one (controller ruling).
    function test_boundToOneEscrow() public view {
        assertEq(f.escrow(), escrow);
    }

    function test_constructorRejectsZeroEscrow() public {
        vm.expectRevert(Feedback.ZeroEscrow.selector);
        new Feedback(gov, address(0));
    }

    function test_unsetJobHasNoOverride() public view {
        (uint8 outcome, uint64 at) = f.overrides(7);
        assertEq(outcome, 0);
        assertEq(at, 0);
    }

    function test_overrideStoresRecordAndEmits() public {
        vm.warp(1_700_000_000);
        vm.expectEmit(true, false, false, true, address(f));
        emit FeedbackOverridden(7, 2);
        vm.prank(gov);
        f.overrideOutcome(7, 2);
        (uint8 outcome, uint64 at) = f.overrides(7);
        assertEq(outcome, 2);
        assertEq(at, 1_700_000_000);

        // A later override replaces the record.
        vm.warp(1_700_000_100);
        vm.prank(gov);
        f.overrideOutcome(7, 1);
        (outcome, at) = f.overrides(7);
        assertEq(outcome, 1);
        assertEq(at, 1_700_000_100);
    }

    function test_overrideRejectsBadOutcome() public {
        uint8[3] memory bad = [uint8(0), 3, 255];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(gov);
            vm.expectRevert(abi.encodeWithSelector(Feedback.BadOutcome.selector, bad[i]));
            f.overrideOutcome(1, bad[i]);
        }
    }

    function test_overrideNonGovernanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, alice));
        f.overrideOutcome(1, 1);
    }

    function test_holdsNoFunds() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(f).call{value: 1 wei}("");
        assertFalse(ok);
    }

    function test_rotationMovesOverrideRight() public {
        vm.prank(gov);
        f.setGovernance(next);
        assertEq(f.governance(), next);

        vm.prank(gov);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, gov));
        f.overrideOutcome(1, 1);

        vm.prank(next);
        f.overrideOutcome(1, 1);
        (uint8 outcome,) = f.overrides(1);
        assertEq(outcome, 1);
    }
}
