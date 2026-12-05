// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StubEscrow, IERC20} from "../src/StubEscrow.sol";
import {TestUSDC} from "../src/TestUSDC.sol";

contract StubEscrowTest is Test {
    TestUSDC usdc;
    StubEscrow escrow;
    address buyer = makeAddr("buyer");
    address seller = makeAddr("seller");
    address eval1 = makeAddr("eval1");
    address eval2 = makeAddr("eval2");
    address stranger = makeAddr("stranger");
    bytes key = abi.encodePacked(bytes32(uint256(0xbeef)));
    bytes32 spec = keccak256("spec");
    uint64 constant CONFIRM = 300;
    uint64 constant EVAL = 600;
    uint64 constant FINAL = 600;
    uint256 constant AMT = 1e6;

    function setUp() public {
        usdc = new TestUSDC();
        address[] memory evs = new address[](2);
        evs[0] = eval1;
        evs[1] = eval2;
        escrow = new StubEscrow(IERC20(address(usdc)), evs, CONFIRM, EVAL, FINAL);
        usdc.mint(buyer, 10e6);
        vm.prank(buyer);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _fund() internal returns (uint256 id) {
        vm.prank(buyer);
        id = escrow.fund(seller, AMT, uint64(block.timestamp + 100), spec, key);
    }

    function _submitted() internal returns (uint256 id) {
        id = _fund();
        vm.prank(seller);
        escrow.submit(id, "cid", keccak256("blob"));
    }

    function _underEval() internal returns (uint256 id) {
        id = _submitted();
        vm.prank(seller);
        escrow.requestEvaluation(id);
    }

    function _state(uint256 id) internal view returns (StubEscrow.State) {
        return escrow.getJob(id).state;
    }

    // --- fund ---

    function test_fund() public {
        vm.expectEmit(true, true, true, true);
        emit StubEscrow.JobFunded(1, buyer, seller, eval2, AMT, uint64(block.timestamp + 100), spec);
        uint256 id = _fund();
        StubEscrow.Job memory j = escrow.getJob(id);
        assertEq(id, 1);
        assertEq(uint8(j.state), uint8(StubEscrow.State.Funded));
        assertEq(j.buyer, buyer);
        assertEq(j.buyerEncKey, key);
        assertEq(usdc.balanceOf(address(escrow)), AMT);
    }

    function test_fund_reverts() public {
        vm.startPrank(buyer);
        vm.expectRevert(StubEscrow.BadInput.selector);
        escrow.fund(buyer, AMT, uint64(block.timestamp + 1), spec, key); // self
        vm.expectRevert(StubEscrow.BadInput.selector);
        escrow.fund(seller, 0, uint64(block.timestamp + 1), spec, key);
        vm.expectRevert(StubEscrow.BadInput.selector);
        escrow.fund(seller, AMT, uint64(block.timestamp), spec, key); // expiry not in future
        vm.expectRevert(StubEscrow.BadInput.selector);
        escrow.fund(seller, AMT, uint64(block.timestamp + 1), spec, hex"01"); // key not 32 bytes
        vm.stopPrank();
    }

    function test_evaluator_is_never_a_party() public {
        usdc.mint(eval2, AMT);
        vm.startPrank(eval2);
        usdc.approve(address(escrow), AMT);
        uint256 id = escrow.fund(seller, AMT, uint64(block.timestamp + 100), spec, key); // round-robin picks eval2 for id 1
        vm.stopPrank();
        assertEq(escrow.getJob(id).evaluator, eval1);
    }

    // --- submit / confirm ---

    function test_submit_and_confirm_pays_seller() public {
        uint256 id = _submitted();
        assertEq(escrow.getJob(id).confirmDeadline, block.timestamp + CONFIRM);
        vm.prank(buyer);
        escrow.confirm(id);
        assertEq(uint8(_state(id)), uint8(StubEscrow.State.Completed));
        assertEq(usdc.balanceOf(seller), AMT);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_submit_reverts() public {
        uint256 id = _fund();
        vm.prank(stranger);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.submit(id, "cid", bytes32(0));
        vm.warp(block.timestamp + 101);
        vm.prank(seller);
        vm.expectRevert(StubEscrow.TooLate.selector);
        escrow.submit(id, "cid", bytes32(0));
        vm.prank(seller);
        vm.expectRevert(StubEscrow.WrongState.selector);
        escrow.submit(99, "cid", bytes32(0));
    }

    function test_confirm_reverts() public {
        uint256 id = _fund();
        vm.prank(buyer);
        vm.expectRevert(StubEscrow.WrongState.selector); // not submitted
        escrow.confirm(id);
        vm.prank(seller);
        escrow.submit(id, "cid", bytes32(0));
        vm.prank(seller);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.confirm(id);
    }

    // --- evaluation ---

    function test_requestEvaluation_then_complete_by_assigned() public {
        uint256 id = _underEval();
        StubEscrow.Job memory j = escrow.getJob(id);
        assertEq(j.evalDeadline, block.timestamp + EVAL);
        assertEq(j.finalDeadline, block.timestamp + EVAL + FINAL);
        vm.prank(j.evaluator);
        escrow.complete(id, keccak256("ok"));
        assertEq(uint8(_state(id)), uint8(StubEscrow.State.Completed));
        assertEq(usdc.balanceOf(seller), AMT);
    }

    function test_reject_refunds_buyer() public {
        uint256 id = _underEval();
        uint256 before = usdc.balanceOf(buyer);
        vm.prank(escrow.getJob(id).evaluator);
        escrow.reject(id, keccak256("bad"));
        assertEq(uint8(_state(id)), uint8(StubEscrow.State.Rejected));
        assertEq(usdc.balanceOf(buyer), before + AMT);
        assertEq(usdc.balanceOf(seller), 0);
    }

    function test_requestEvaluation_reverts() public {
        uint256 id = _submitted();
        vm.prank(buyer);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.requestEvaluation(id);
        vm.warp(block.timestamp + CONFIRM + 1);
        vm.prank(seller);
        vm.expectRevert(StubEscrow.TooLate.selector);
        escrow.requestEvaluation(id);
    }

    function test_verdict_roles_and_windows() public {
        uint256 id = _underEval();
        StubEscrow.Job memory j = escrow.getJob(id);
        address other = j.evaluator == eval1 ? eval2 : eval1;
        // Before evalDeadline only the assigned evaluator.
        vm.prank(other);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.complete(id, 0);
        vm.prank(stranger);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.reject(id, 0);
        // Between evalDeadline and finalDeadline any approved evaluator; strangers still not.
        vm.warp(j.evalDeadline + 1);
        vm.prank(stranger);
        vm.expectRevert(StubEscrow.NotAllowed.selector);
        escrow.complete(id, 0);
        vm.prank(other);
        escrow.complete(id, 0);
        assertEq(usdc.balanceOf(seller), AMT);
    }

    function test_no_verdict_after_finalDeadline() public {
        uint256 id = _underEval();
        StubEscrow.Job memory j = escrow.getJob(id);
        vm.warp(j.finalDeadline + 1);
        vm.prank(j.evaluator);
        vm.expectRevert(StubEscrow.TooLate.selector);
        escrow.complete(id, 0);
    }

    function test_verdict_requires_UnderEvaluation() public {
        uint256 id = _submitted();
        vm.prank(eval1);
        vm.expectRevert(StubEscrow.WrongState.selector);
        escrow.complete(id, 0);
    }

    // --- refunds (TRD 3.1: three paths) ---

    function test_refund_after_expiry() public {
        uint256 id = _fund();
        vm.expectRevert(StubEscrow.TooEarly.selector);
        escrow.claimRefund(id);
        vm.warp(block.timestamp + 101);
        vm.expectEmit(true, true, true, true);
        emit StubEscrow.JobRefunded(id, uint8(StubEscrow.RefundReason.Expiry));
        vm.prank(stranger); // anyone can call; funds still go to the buyer
        escrow.claimRefund(id);
        assertEq(usdc.balanceOf(buyer), 10e6);
        assertEq(usdc.balanceOf(stranger), 0);
    }

    function test_refund_after_confirmDeadline() public {
        uint256 id = _submitted();
        vm.warp(block.timestamp + CONFIRM);
        vm.expectRevert(StubEscrow.TooEarly.selector);
        escrow.claimRefund(id);
        vm.warp(block.timestamp + 1);
        vm.expectEmit(true, true, true, true);
        emit StubEscrow.JobRefunded(id, uint8(StubEscrow.RefundReason.NoConfirmation));
        escrow.claimRefund(id);
        assertEq(uint8(_state(id)), uint8(StubEscrow.State.Refunded));
        assertEq(usdc.balanceOf(buyer), 10e6);
    }

    function test_refund_after_finalDeadline() public {
        uint256 id = _underEval();
        StubEscrow.Job memory j = escrow.getJob(id);
        vm.warp(j.finalDeadline);
        vm.expectRevert(StubEscrow.TooEarly.selector);
        escrow.claimRefund(id);
        vm.warp(j.finalDeadline + 1);
        vm.expectEmit(true, true, true, true);
        emit StubEscrow.JobRefunded(id, uint8(StubEscrow.RefundReason.EvaluationTimeout));
        escrow.claimRefund(id);
        assertEq(usdc.balanceOf(buyer), 10e6);
    }

    function test_no_refund_after_settlement() public {
        uint256 id = _submitted();
        vm.prank(buyer);
        escrow.confirm(id);
        vm.warp(block.timestamp + 10_000);
        vm.expectRevert(StubEscrow.WrongState.selector);
        escrow.claimRefund(id);
    }

    // --- invariant 1: funds only to that job's buyer or seller ---

    function testFuzz_funds_only_reach_buyer_or_seller(uint8 path, uint32 warp) public {
        uint256 id = _underEval();
        StubEscrow.Job memory j = escrow.getJob(id);
        vm.warp(block.timestamp + warp);
        uint256 p = path % 3;
        if (p == 0 && block.timestamp <= j.evalDeadline) {
            vm.prank(j.evaluator);
            escrow.complete(id, 0);
        } else if (p == 1 && block.timestamp <= j.evalDeadline) {
            vm.prank(j.evaluator);
            escrow.reject(id, 0);
        } else if (block.timestamp > j.finalDeadline) {
            vm.prank(stranger);
            escrow.claimRefund(id);
        } else {
            return;
        }
        assertEq(usdc.balanceOf(buyer) + usdc.balanceOf(seller), 10e6);
        assertEq(usdc.balanceOf(eval1) + usdc.balanceOf(eval2) + usdc.balanceOf(stranger), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }
}
